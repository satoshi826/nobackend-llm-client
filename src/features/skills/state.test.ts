import 'fake-indexeddb/auto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../lib/db/schema';
import { readSkillSources } from '../../lib/skills/package';
import { zip } from '../../lib/zip';
import { allSkills, builtinSkills, loadSkills, readSkillFile, reviewImport, saveImported, saveSkill, skillFileList, skills } from './state';
import { saveSettings } from '../../state/settings';
import { contributedDynamicTools } from '../../state/tool-registry';
import { checkArguments } from '../../lib/tools/check';
import type { Conversation, MessageRecord } from '../../lib/db/schema';
import type { ModelInfo } from '../../lib/providers/types';
import { setFileToolsVariant as useFileTools } from '../files';

// These are the classic file tools' (list_files, search_files, move_file, delete_file), and what their results say
beforeAll(() => useFileTools('classic'));
afterAll(() => useFileTools('bash'));

const md = (body: string, extra = '') => `---\nname: forms\ndescription: Fills forms.\n${extra}---\n${body}\n`;
const blob = (s: string | Uint8Array) => new Blob([s as BlobPart]);

async function pkgOf(entries: Record<string, string | Uint8Array>) {
  const file = await zip(Object.entries(entries).map(([name, data]) => ({ name: `forms/${name}`, data: blob(data) })));
  const { packages, errors } = await readSkillSources([{ path: 'forms.zip', file }]);
  expect(errors).toEqual([]);
  return packages[0];
}

const ctx = { conv: { id: 'c' } as Conversation, messageId: 'm', model: { capabilities: { tools: true } } as ModelInfo, history: [] as MessageRecord[] };
const msg = (o: Partial<MessageRecord>): MessageRecord => ({ id: 'x', conversationId: 'c', parentId: null, role: 'user', parts: [], createdAt: 1, status: 'done', ...o });
const call = (name: string, input: unknown) => msg({ role: 'assistant', parts: [{ type: 'tool', toolCallId: 't', name, argsText: '', input, state: 'output-available' }] });

beforeEach(async () => {
  await Promise.all(db().tables.map((t) => t.clear()));
  await loadSkills();
});

describe('skills brought in, and their files for the tools', () => {
  it('saves a new skill with its files; lists them and reads text as text, the rest as bytes', async () => {
    const pkg = await pkgOf({ 'SKILL.md': md('Use scripts/b.js.', 'license: MIT\n'), 'reference/a.md': '# A', 'scripts/b.js': 'b()', 'assets/x.png': new Uint8Array([137, 80, 0]) });
    const review = await reviewImport(pkg);
    expect(review.existing).toBeUndefined();
    expect([...review.status.values()]).toEqual(['added', 'added', 'added']);
    const s = await saveImported(pkg);
    expect(s).toMatchObject({ name: 'forms', body: 'Use scripts/b.js.', frontmatter: 'license: MIT' });
    expect(await skillFileList(s.id)).toEqual([
      { path: 'assets/x.png', mime: 'image/png', bytes: 3 },
      { path: 'reference/a.md', mime: 'text/markdown', bytes: 3 },
      { path: 'scripts/b.js', mime: 'text/javascript', bytes: 3 }
    ]);
    expect(await readSkillFile(s.id, 'reference/a.md')).toBe('# A');
    expect(await readSkillFile(s.id, './Scripts\\B.js')).toBe('b()');
    const png = await readSkillFile(s.id, 'assets/x.png');
    expect(png).toBeInstanceOf(Blob);
    expect((png as Blob).type).toBe('image/png');
    expect(await readSkillFile(s.id, 'nope.md')).toBeUndefined();
    await expect(readSkillFile(s.id, '../x')).rejects.toThrow();
    expect(await skillFileList('builtin:skill-creator')).toEqual([]);
  });

  it('reviews an update: the existing skill, files added, changed, the same and removed; saving replaces them all', async () => {
    const first = await saveImported(await pkgOf({ 'SKILL.md': md('Old steps.', 'license: MIT\n'), 'a.md': 'A', 'b.md': 'B', 'c.md': 'C' }));
    const pkg = await pkgOf({ 'SKILL.md': md('New steps.'), 'a.md': 'A', 'b.md': 'B!', 'd.md': 'D' });
    const review = await reviewImport(pkg);
    expect(review.existing?.id).toBe(first.id);
    expect(review.existing?.body).toBe('Old steps.');
    expect(Object.fromEntries(review.status)).toEqual({ 'a.md': 'same', 'b.md': 'changed', 'd.md': 'added' });
    expect(review.removed.map((f) => f.path)).toEqual(['c.md']);
    const s = await saveImported(pkg);
    expect(s.id).toBe(first.id);
    expect(s.body).toBe('New steps.');
    // The new SKILL.md has no other keys: none are kept from the old one
    expect(s.frontmatter).toBeUndefined();
    expect((await skillFileList(s.id)).map((f) => f.path)).toEqual(['a.md', 'b.md', 'd.md']);
    expect(await readSkillFile(s.id, 'b.md')).toBe('B!');
    expect(skills.value).toHaveLength(1);
  });

  it('keeps a skill\'s files and other front matter keys when it is saved without them (editing)', async () => {
    const s = await saveImported(await pkgOf({ 'SKILL.md': md('Steps.', 'license: MIT\n'), 'a.md': 'A' }));
    const saved = await saveSkill({ name: 'forms', description: 'Fills forms.', body: 'Better steps.', modelInvocable: true }, s.id, 'model');
    expect(saved.frontmatter).toBe('license: MIT');
    expect((await skillFileList(s.id)).map((f) => f.path)).toEqual(['a.md']);
  });

  it('offers the file tools without a working folder once a skill is loaded in the conversation', async () => {
    await saveImported(await pkgOf({ 'SKILL.md': md('Steps.'), 'a.js': 'a()' }));
    const reads = (turn: MessageRecord, history: MessageRecord[] = []) => contributedDynamicTools({ ...ctx, history }, turn).some((x) => x.name === 'read_file');
    expect(reads(msg({ role: 'assistant' }))).toBe(false);
    expect(reads(call('load_skill', { name: 'forms' }))).toBe(true);
    // Its SKILL.md read with read_file, or picked in the input box of an earlier message
    expect(reads(call('read_file', { path: '/skills/forms/SKILL.md' }))).toBe(true);
    expect(reads(msg({ role: 'assistant' }), [msg({ skills: [{ name: 'forms', body: 'Steps.' }] })])).toBe(true);
  });
});

describe("a skill's folder, as file tools reach it", () => {
  const picked = msg({ skills: [{ name: 'forms', body: 'Steps.' }] });
  const run = async (name: string, raw: unknown) => {
    const t = contributedDynamicTools({ ...ctx, history: [picked] }, msg({ role: 'assistant' })).find((x) => x.name === name)!;
    return t.execute(t.prepare(checkArguments(t, raw)), { signal: new AbortController().signal } as any);
  };
  const forms = () => skills.value.find((s) => s.name === 'forms')!;

  it("makes a skill by its SKILL.md, marked as the model's, and saves its other files beside it", async () => {
    await run('write_file', { path: '/skills/forms/SKILL.md', content: md('Run scripts/fill.js.', 'license: MIT\n') });
    expect(forms()).toMatchObject({ description: 'Fills forms.', body: 'Run scripts/fill.js.', frontmatter: 'license: MIT', createdBy: 'model' });
    await run('write_file', { path: '/skills/forms/scripts/fill.js', content: 'fill()' });
    expect(await skillFileList(forms().id)).toEqual([{ path: 'scripts/fill.js', mime: 'text/javascript', bytes: 6 }]);
    expect((await run('read_file', { path: '/skills/forms/SKILL.md' })).content).toContain('     2\tname: forms');
    expect((await run('list_files', { pattern: '/skills/forms/**' })).content).toMatch(/^\/skills\/forms\/scripts\/fill\.js \(text\/javascript, 6 bytes\)\n\/skills\/forms\/SKILL\.md \(text\/markdown, \d+ bytes\)$/);
  });

  it('changes its SKILL.md in place, keeping its files and the keys written in it, and changes, moves and deletes its files', async () => {
    const s = await saveImported(await pkgOf({ 'SKILL.md': md('Old steps.', 'license: MIT\n'), 'a.md': 'A', 'b.md': 'B' }));
    await run('edit_file', { path: '/skills/forms/SKILL.md', old_string: 'Old steps.', new_string: 'New steps.' });
    expect(forms()).toMatchObject({ id: s.id, body: 'New steps.', frontmatter: 'license: MIT' });
    expect(forms().createdBy).toBeUndefined();
    await run('edit_file', { path: '/skills/forms/a.md', old_string: 'A', new_string: 'A!' });
    expect(await readSkillFile(s.id, 'a.md')).toBe('A!');
    await run('move_file', { path: '/skills/forms/b.md', to: '/skills/forms/ref/b.md' });
    await run('delete_file', { path: '/skills/forms/a.md' });
    expect((await skillFileList(s.id)).map((f) => f.path)).toEqual(['ref/b.md']);
    expect(await readSkillFile(s.id, 'ref/b.md')).toBe('B');
    // Past a skill's limits nothing is saved
    await expect(run('write_file', { path: '/skills/forms/ref', content: 'x' })).rejects.toMatchObject({ english: '"ref" is a file, so it can\'t be used as a folder.' });
    expect((await skillFileList(s.id)).map((f) => f.path)).toEqual(['ref/b.md']);
  });
});

describe('built-in skills', () => {
  it('offers page-api only while the page API setting is on', async () => {
    const names = () => allSkills.value.map((s) => s.name);
    expect(names()).toContain('skill-creator');
    expect(names()).not.toContain('page-api');
    await saveSettings({ pageApi: true });
    try {
      expect(names()).toContain('page-api');
      expect(builtinSkills.value.find((s) => s.name === 'page-api')!.body).toContain('nbl.chat.completions.create({');
    } finally {
      await saveSettings({ pageApi: false });
    }
    expect(names()).not.toContain('page-api');
  });
});
