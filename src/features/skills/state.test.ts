import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, textBytes } from '../../lib/db/schema';
import * as stored from '../../lib/db/skills';
import { BUILTIN_CONTENTS } from '../../lib/skills/builtin-bodies';
import { cleanSkillPath, skillFilesProblem } from '../../lib/skills/files';
import { readSkillSources } from '../../lib/skills/package';
import { zip } from '../../lib/zip';
import { allSkills, builtinSkills, filesOf, loadSkills, readSkillFile, reviewImport, saveImported, saveSkill, skillFileList, skills } from './state';
import { saveSettings } from '../../state/settings';
import { loadLaterData } from '../../state/lifecycle';
import { contributedDynamicTools, contributedTools, type ToolProviderContext } from '../../state/tool-registry';
import type { Conversation, MessageRecord } from '../../lib/db/schema';
import type { ModelInfo } from '../../lib/providers/types';
import { toDefinition, type ToolContext } from '../../lib/tools/types';
import { fake } from '../../test-fakes';
import { conversations } from '../../state/conversations';
import { makeFolder } from '../../lib/db/files';


const md = (body: string, extra = '') => `---\nname: forms\ndescription: Fills forms.\n${extra}---\n${body}\n`;
const blob = (s: string | Uint8Array) => new Blob([typeof s === 'string' ? s : new Uint8Array(s)]);

async function pkgOf(entries: Record<string, string | Uint8Array>) {
  const file = await zip(Object.entries(entries).map(([name, data]) => ({ name: `forms/${name}`, data: blob(data) })));
  const { packages, errors } = await readSkillSources([{ path: 'forms.zip', file }]);
  expect(errors).toEqual([]);
  return packages[0]!;
}

const ctx: ToolProviderContext = { conv: fake<Conversation>({ id: 'c' }), messageId: 'm', model: fake<ModelInfo>({ capabilities: { tools: true } }), history: [] };
const msg = (o: Partial<MessageRecord>): MessageRecord => ({ id: 'x', conversationId: 'c', parentId: null, role: 'user', parts: [], createdAt: 1, status: 'done', ...o });
const call = (name: string, input: unknown) => msg({ role: 'assistant', parts: [{ type: 'tool', toolCallId: 't', name, argsText: '', input, state: 'output-available' }] });

beforeEach(async () => {
  await Promise.all(db().tables.map((t) => t.clear()));
  await loadSkills();
});

it('keeps a skill changed while the skills are read (after an import)', async () => {
  const s = await saveSkill({ name: 'forms', description: 'Fills forms.', body: 'one', modelInvocable: true });
  const { listSkills } = stored;
  vi.spyOn(stored, 'listSkills').mockImplementationOnce(async () => {
    const read = await listSkills();
    await saveSkill({ ...s, body: 'two' }, s.id);
    return read;
  });
  await loadSkills();
  expect(skills.value.map((x) => x.body)).toEqual(['two']);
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
    if (!(png instanceof Blob)) throw new Error('not a Blob');
    expect(png.type).toBe('image/png');
    expect(await readSkillFile(s.id, 'nope.md')).toBeUndefined();
    await expect(readSkillFile(s.id, '../x')).rejects.toThrow();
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

  it('offers the file tools of no working folder, defined the same before and after a skill is loaded', async () => {
    await saveImported(await pkgOf({ 'SKILL.md': md('Steps.'), 'a.js': 'a()' }));
    const tools = (turn: MessageRecord, history: MessageRecord[] = []) => contributedDynamicTools({ ...ctx, history }, turn).map(toDefinition);
    const before = tools(msg({ role: 'assistant' }));
    expect(before.map((t) => t.name)).toEqual(['bash', 'write_file', 'fetch_file', 'ask_user']);
    expect(tools(call('load_skill', { name: 'forms' }))).toEqual(before);
    expect(tools(msg({ role: 'assistant' }), [msg({ skills: [{ name: 'forms', body: 'Steps.' }] })])).toEqual(before);
  });
});

describe("a skill's folder, as file tools reach it", () => {
  const picked = msg({ skills: [{ name: 'forms', body: 'Steps.' }] });
  // In a conversation with a working folder, where read_file and edit_file are there
  beforeEach(async () => {
    conversations.value = [fake<Conversation>({ id: 'c', workDirId: await makeFolder('work/') })];
  });
  const run = async (name: string, raw: unknown) => {
    const conv = conversations.value[0]!;
    const t = contributedDynamicTools({ ...ctx, conv, history: [picked] }, msg({ role: 'assistant' })).find((x) => x.name === name)!;
    return t.execute(t.prepare(raw), fake<ToolContext>({ signal: new AbortController().signal }));
  };
  const forms = () => skills.value.find((s) => s.name === 'forms')!;

  it("makes a skill by its SKILL.md, marked as the model's, and saves its other files beside it", async () => {
    await run('write_file', { path: '/skills/forms/SKILL.md', content: md('Run scripts/fill.js.', 'license: MIT\n') });
    expect(forms()).toMatchObject({ description: 'Fills forms.', body: 'Run scripts/fill.js.', frontmatter: 'license: MIT', createdBy: 'model' });
    await run('write_file', { path: '/skills/forms/scripts/fill.js', content: 'fill()' });
    expect(await skillFileList(forms().id)).toEqual([{ path: 'scripts/fill.js', mime: 'text/javascript', bytes: 6 }]);
    expect((await run('read_file', { path: '/skills/forms/SKILL.md' })).content).toContain('     2\tname: forms');
  });

  it('changes its SKILL.md in place, keeping its files and the keys written in it, and changes its files', async () => {
    const s = await saveImported(await pkgOf({ 'SKILL.md': md('Old steps.', 'license: MIT\n'), 'a.md': 'A', 'b.md': 'B' }));
    await run('edit_file', { path: '/skills/forms/SKILL.md', old_string: 'Old steps.', new_string: 'New steps.' });
    expect(forms()).toMatchObject({ id: s.id, body: 'New steps.', frontmatter: 'license: MIT' });
    expect(forms().createdBy).toBeUndefined();
    await run('edit_file', { path: '/skills/forms/a.md', old_string: 'A', new_string: 'A!' });
    expect(await readSkillFile(s.id, 'a.md')).toBe('A!');
    // Past a skill's limits nothing is saved
    await expect(run('write_file', { path: '/skills/forms/a.md/x.md', content: 'x' })).rejects.toMatchObject({ english: '"a.md" is a file, so it can\'t be used as a folder.' });
    expect((await skillFileList(s.id)).map((f) => f.path)).toEqual(['a.md', 'b.md']);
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
      // Their bodies come once what the first screen does not need is loaded
      expect(builtinSkills.value.find((s) => s.name === 'page-api')!.body).toBe('');
      await loadLaterData();
      expect(builtinSkills.value.find((s) => s.name === 'page-api')!.body).toContain('nbl.chat.completions.create({');
    } finally {
      await saveSettings({ pageApi: false });
    }
    expect(names()).not.toContain('page-api');
  });

  it("lists a built-in skill's other files when it is loaded, and lets tools read them and change none", async () => {
    await loadLaterData();
    conversations.value = [fake<Conversation>({ id: 'c', workDirId: await makeFolder('work/') })];
    const tool = (name: string) => [...contributedTools(ctx), ...contributedDynamicTools({ ...ctx, conv: conversations.value[0]! }, call('load_skill', { name: 'skill-creator' }))].find((x) => x.name === name)!;
    const run = async (name: string, raw: unknown) => tool(name).execute(tool(name).prepare(raw), fake<ToolContext>({ signal: new AbortController().signal }));
    const content = BUILTIN_CONTENTS['skill-creator']!;
    content.files = [{ path: 'reference/a.md', text: '# Ä' }];
    try {
      expect((await run('load_skill', { name: 'skill-creator' })).content).toMatch(/\n\nFiles in \/skills\/skill-creator\/ \(1; read-only; run a script.*\):\n- \/skills\/skill-creator\/reference\/a\.md \(4 bytes\)$/);
      expect((await run('read_file', { path: '/skills/skill-creator/reference/a.md' })).content).toContain('# Ä');
      expect((await run('read_file', { path: '/skills/skill-creator/Reference/A.md' })).content).toContain('# Ä');
      await expect(run('edit_file', { path: '/skills/skill-creator/reference/a.md', old_string: 'Ä', new_string: 'B' })).rejects.toThrow('組み込み');
      await expect(run('write_file', { path: '/skills/skill-creator/reference/b.md', content: 'B' })).rejects.toThrow('組み込み');
      expect(filesOf('builtin:skill-creator')).toEqual([{ path: 'reference/a.md', mime: 'text/markdown', bytes: 4 }]);
    } finally {
      delete content.files;
    }
  });

  it('ships files that a skill may hold', () => {
    for (const { files = [] } of Object.values(BUILTIN_CONTENTS)) expect(skillFilesProblem(files.map((f) => ({ path: cleanSkillPath(f.path), bytes: textBytes(f.text) })))).toBeNull();
  });
});
