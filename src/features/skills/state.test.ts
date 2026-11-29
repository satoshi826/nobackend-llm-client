import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../lib/db/schema';
import { readSkillSources } from '../../lib/skills/package';
import { zip } from '../../lib/zip';
import { loadSkills, readSkillFile, reviewImport, saveImported, saveSkill, skillFileList, skillFilesChange, skills } from './state';
import { makeSaveSkillTool } from './tools';
import { contributedDynamicTools } from '../../state/tool-registry';
import type { Conversation, MessageRecord } from '../../lib/db/schema';
import type { ModelInfo } from '../../lib/providers/types';

const md = (body: string, extra = '') => `---\nname: forms\ndescription: Fills forms.\n${extra}---\n${body}\n`;
const blob = (s: string | Uint8Array) => new Blob([s as BlobPart]);

async function pkgOf(entries: Record<string, string | Uint8Array>) {
  const file = await zip(Object.entries(entries).map(([name, data]) => ({ name: `forms/${name}`, data: blob(data) })));
  const { packages, errors } = await readSkillSources([{ path: 'forms.zip', file }]);
  expect(errors).toEqual([]);
  return packages[0];
}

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

  it('keeps a skill\'s files and other front matter keys when it is saved without them (editing, save_skill)', async () => {
    const s = await saveImported(await pkgOf({ 'SKILL.md': md('Steps.', 'license: MIT\n'), 'a.md': 'A' }));
    const saved = await saveSkill({ name: 'forms', description: 'Fills forms.', body: 'Better steps.', modelInvocable: true }, s.id, 'model');
    expect(saved.frontmatter).toBe('license: MIT');
    expect((await skillFileList(s.id)).map((f) => f.path)).toEqual(['a.md']);
  });

  it('offers read_skill_file and run_skill_script once a skill with files is loaded in the conversation, over those skills only', async () => {
    await saveImported(await pkgOf({ 'SKILL.md': md('Steps.'), 'a.md': 'A' }));
    await saveSkill({ name: 'plain', description: 'Plain.', body: 'Plain steps.', modelInvocable: true });
    const ctx = { conv: { id: 'c' } as Conversation, messageId: 'm', model: { capabilities: { tools: true } } as ModelInfo, history: [] as MessageRecord[] };
    const msg = (o: Partial<MessageRecord>): MessageRecord => ({ id: 'x', conversationId: 'c', parentId: null, role: 'user', parts: [], createdAt: 1, status: 'done', ...o });
    const loaded = (name: string) => msg({ role: 'assistant', parts: [{ type: 'tool', toolCallId: 't', name: 'load_skill', argsText: '', input: { name }, state: 'output-available' }] });
    // The skills' own (the files feature, imported with them, adds its tools too)
    const names = (turn: MessageRecord, history: MessageRecord[] = []) => contributedDynamicTools({ ...ctx, history }, turn).map((x) => x.name).filter((x) => x.includes('skill'));
    expect(names(msg({ role: 'assistant' }))).toEqual([]);
    expect(names(loaded('plain'))).toEqual([]);
    expect(names(loaded('forms'))).toEqual(['read_skill_file', 'run_skill_script']);
    // Saved by the model in the conversation: it wrote the instructions, so its scripts can be tried at once
    const saved = msg({ role: 'assistant', parts: [{ type: 'tool', toolCallId: 't', name: 'save_skill', argsText: '', input: { name: 'forms' }, state: 'output-available' }] });
    expect(names(saved)).toEqual(['read_skill_file', 'run_skill_script']);
    // Picked in the input box of an earlier message
    const tool = contributedDynamicTools({ ...ctx, history: [msg({ skills: [{ name: 'forms', body: 'Steps.' }] })] }, msg({ role: 'assistant' })).find((x) => x.name === 'read_skill_file')!;
    expect((tool.parameters as any).properties.skill.enum).toEqual(['forms']);
    expect((await tool.execute(tool.prepare({ skill: 'forms', path: 'a.md' }), { signal: new AbortController().signal } as any)).content).toContain('     1\tA');
  });
});

describe('save_skill with files copied from the working folder', () => {
  // The working folder, by path: a text, or bytes
  const work: Record<string, string | Blob> = {
    'fill.js': "console.log('filled');\n",
    'form.md': '# Form',
    'logo.png': new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
    'big.bin': new Blob([new Uint8Array(5 * 1024 ** 2 + 1)]),
    'part.bin': new Blob([new Uint8Array(4.5 * 1024 ** 2)])
  };
  const tool = makeSaveSkillTool({
    find: (name) => skills.value.find((s) => s.name === name),
    files: (name, copies, remove) => skillFilesChange(name, copies, remove, async (ref) => (ref in work ? { data: work[ref] } : undefined)),
    save: (draft, id, files) => saveSkill(draft, id, 'model', files)
  });
  const ctx = { signal: new AbortController().signal } as any;
  const save = async (raw: Record<string, unknown>) => tool.execute(tool.prepare({ name: 'filler', description: 'Fills forms.', body: 'Run scripts/fill.js.', ...raw }), ctx);
  const filler = () => skills.value.find((s) => s.name === 'filler')!;

  it('creates a skill with the files given, text as text and bytes as bytes, and says what it has', async () => {
    const r = await save({ files: [{ path: 'scripts\\fill.js', from: 'fill.js' }, { path: 'assets/logo.png', from: 'logo.png' }] });
    expect(r.content).toBe('Created the skill "filler".\nIts files (2):\n- assets/logo.png (binary: image/png, 4 bytes)\n- scripts/fill.js (23 bytes)\nrun_skill_script can run its scripts now.');
    expect(await skillFileList(filler().id)).toEqual([
      { path: 'assets/logo.png', mime: 'image/png', bytes: 4 },
      { path: 'scripts/fill.js', mime: 'text/javascript', bytes: 23 }
    ]);
    expect(await readSkillFile(filler().id, 'scripts/fill.js')).toBe("console.log('filled');\n");
    expect([...new Uint8Array(await ((await readSkillFile(filler().id, 'assets/logo.png')) as Blob).arrayBuffer())]).toEqual([137, 80, 78, 71]);
    expect(filler().createdBy).toBe('model');
  });

  it('on an update adds, replaces and removes the files named and keeps the rest; without files keeps them all', async () => {
    await save({ files: [{ path: 'scripts/fill.js', from: 'fill.js' }, { path: 'assets/logo.png', from: 'logo.png' }, { path: 'reference/old.md', from: 'form.md' }] });
    const change = await skillFilesChange('filler', [{ path: 'scripts/fill.js', from: 'form.md' }, { path: 'reference/form.md', from: 'form.md' }, { path: 'assets/logo.png', from: 'logo.png' }], ['reference/old.md'], async (ref) => ({ data: work[ref] }));
    expect(change.copied.map((f) => [f.path, f.status])).toEqual([['scripts/fill.js', 'changed'], ['reference/form.md', 'added'], ['assets/logo.png', 'same']]);
    expect([change.kept, change.removed.map((f) => f.path)]).toEqual([[], ['reference/old.md']]);
    const r = await save({ files: [{ path: 'scripts/fill.js', from: 'form.md' }, { path: 'reference/form.md', from: 'form.md' }], remove: ['Reference/Old.md'] });
    expect(r.content).toBe('Updated the skill "filler".\nIts files (3):\n- assets/logo.png (binary: image/png, 4 bytes)\n- reference/form.md (6 bytes)\n- scripts/fill.js (6 bytes)\nrun_skill_script can run its scripts now.');
    expect(await readSkillFile(filler().id, 'scripts/fill.js')).toBe('# Form');
    // Only a removal: no note on scripts
    expect((await save({ remove: ['reference/form.md'] })).content).toBe('Updated the skill "filler".\nIts files (2):\n- assets/logo.png (binary: image/png, 4 bytes)\n- scripts/fill.js (6 bytes)');
    expect((await save({ body: 'Better.' })).content).toBe('Updated the skill "filler".');
    expect((await skillFileList(filler().id)).map((f) => f.path)).toEqual(['assets/logo.png', 'scripts/fill.js']);
    // A path both copied to and removed is replaced
    expect(tool.prepare({ name: 'filler', description: 'd', body: 'b', files: [{ path: 'a.md', from: 'form.md' }], remove: ['a.md', 'b.md', 'b.md'] }).remove).toEqual(['b.md']);
  });

  it('refuses paths outside the skill or at SKILL.md, files not found, files to remove it does not have, and files past the limits', async () => {
    const english = (e: unknown) => (e as { english?: string }).english;
    const refused = (raw: Record<string, unknown>) => {
      try {
        tool.prepare({ name: 'filler', description: 'd', body: 'b', ...raw });
      } catch (e) {
        return english(e);
      }
    };
    expect(refused({ files: [{ path: '../x.js', from: 'fill.js' }] })).toBe('"../x.js" points outside the skill\'s folder. Use a path inside it.');
    expect(refused({ files: [{ path: '/etc/x', from: 'fill.js' }] })).toMatch(/outside the skill/);
    expect(refused({ remove: ['../SKILL.md'] })).toMatch(/outside the skill/);
    expect(refused({ files: [{ path: './skill.md', from: 'form.md' }] })).toBe("SKILL.md is the skill's instructions, so it can't be a file at the top of its folder.");
    expect(refused({ files: [{ path: 'a.js' }] })).toBe('from (the working-folder file to copy) is missing in files.');
    expect(refused({ files: Array.from({ length: 201 }, (_, i) => ({ path: `f${i}.md`, from: 'form.md' })) })).toBe('Too many files. A skill can have up to 200.');
    await expect(save({ files: [{ path: 'a.js', from: 'none.js' }] })).rejects.toMatchObject({ english: 'There is no file "none.js" in this conversation. Give a path in the working folder, or an id.' });
    await expect(save({ remove: ['a.md'] })).rejects.toMatchObject({ english: 'The skill "filler" has no file "a.md". Use a path listed in load_skill\'s result.' });
    await expect(save({ files: [{ path: 'big.bin', from: 'big.bin' }] })).rejects.toMatchObject({ english: '"big.bin" is too large. Each file can be up to 5.0 MB.' });
    await expect(save({ files: [0, 1, 2, 3, 4].map((i) => ({ path: `part${i}.bin`, from: 'part.bin' })) })).rejects.toMatchObject({ english: "The files are too large together. A skill's files can add up to 20.0 MB." });
    await expect(save({ files: [{ path: 'a', from: 'form.md' }, { path: 'a/b.md', from: 'form.md' }] })).rejects.toMatchObject({ english: '"a" is a file, so it can\'t be used as a folder.' });
    // Nothing was saved
    expect(skills.value).toEqual([]);
  });
});

