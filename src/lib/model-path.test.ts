import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setLang, TranslatedError } from './i18n';
import { attachmentNames, isSkillPath, resolveModelGlob, resolveModelPath, skillMdOf, skillPath, userPath } from './model-path';

// Messages are matched in English
beforeAll(() => setLang('en'));
afterAll(() => setLang('ja'));

const skills = [
  { name: 'pdf-filler', builtin: false },
  { name: 'skill-creator', builtin: true }
];
const attachments = [
  { id: 'p1', name: 'photo.png' },
  { id: 'p2', name: 'photo (2).png' }
];
const at = (workDir: string) => ({ workDir, skills, attachments });
const ctx = at('todo-app/');

/** The English text a refusal gives the model */
function refusal(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(TranslatedError);
    return (e as TranslatedError).english;
  }
  throw new Error('not refused');
}

describe('paths in the working folder', () => {
  it('takes absolute and relative paths alike, cleaned', () => {
    for (const p of ['/user/todo-app/js/app.js', 'js/app.js', './js//app.js', 'js\\app.js', ' /user/Todo-App/js/app.js ', '\\user\\todo-app\\js\\app.js'])
      expect(resolveModelPath(p, ctx, 'read')).toEqual({ store: 'work', inner: 'js/app.js' });
    expect(resolveModelPath('Ka\u0301.md', ctx, 'write')).toEqual({ store: 'work', inner: 'Ká.md' });
  });

  it('reaches a nested or numbered working folder by its whole path', () => {
    expect(resolveModelPath('/user/projects/todo/index.html', at('projects/todo/'), 'read')).toEqual({ store: 'work', inner: 'index.html' });
    expect(resolveModelPath('/user/todo-app (2)/index.html', at('todo-app (2)/'), 'write')).toEqual({ store: 'work', inner: 'index.html' });
    expect(refusal(() => resolveModelPath('/user/projects/index.html', at('projects/todo/'), 'read'))).toMatch(/outside this conversation's working folder: file tools reach only \/user\/projects\/todo\//);
  });

  it('leaves a relative path that starts with the folder\'s name to the tool', () => {
    expect(resolveModelPath('todo-app/index.html', ctx, 'read')).toEqual({ store: 'work', inner: 'todo-app/index.html' });
  });

  it('refuses any other folder under /user, saying which one it reaches (R2, R3)', () => {
    for (const p of ['/user/other/x.md', '/user/old-name/index.html', '/user/todo-app2/x.md', '/user/', '/user'])
      expect(refusal(() => resolveModelPath(p, ctx, 'read'))).toBe(`"${p}" is outside this conversation's working folder: file tools reach only /user/todo-app/… (a relative path starts there).`);
  });

  it('refuses a folder, pointing to list_files', () => {
    expect(refusal(() => resolveModelPath('/user/todo-app/', ctx, 'read'))).toMatch(/is a folder, not a file: list_files with the pattern "\/user\/todo-app\/\*\*"/);
    expect(refusal(() => resolveModelPath('.', ctx, 'read'))).toMatch(/is a folder/);
  });
});

describe('a conversation with no working folder yet', () => {
  const none = at('');

  it('makes the folder a write names (R5)', () => {
    expect(resolveModelPath('/user/counter-page/index.html', none, 'write')).toEqual({ store: 'work', inner: 'index.html', makes: 'counter-page/' });
    expect(resolveModelPath('/user/a/b/c.md', none, 'write')).toEqual({ store: 'work', inner: 'b/c.md', makes: 'a/' });
  });

  it('refuses reads, deletes and relative writes, saying how the folder is made (R4)', () => {
    const r4 = /no working folder yet: write, copy or fetch its first file into \/user\/<folder>\/<path> to make it, naming <folder> after what you are making/;
    expect(refusal(() => resolveModelPath('index.html', none, 'write'))).toMatch(r4);
    expect(refusal(() => resolveModelPath('/user/a/x.md', none, 'read'))).toMatch(r4);
    expect(refusal(() => resolveModelPath('/user/a/x.md', none, 'delete'))).toMatch(r4);
    expect(refusal(() => resolveModelPath('/user/a', none, 'write'))).toMatch(r4);
    expect(refusal(() => resolveModelPath('/user/', none, 'write'))).toMatch(r4);
  });
});

describe('paths in skills', () => {
  it('names a skill\'s file, and its SKILL.md whatever its case', () => {
    expect(resolveModelPath('/skills/pdf-filler/scripts/fill.js', ctx, 'write')).toEqual({ store: 'skill', skill: 'pdf-filler', inner: 'scripts/fill.js' });
    expect(resolveModelPath('/Skills/pdf-filler\\skill.md', ctx, 'read')).toEqual({ store: 'skill', skill: 'pdf-filler', inner: 'SKILL.md' });
    expect(resolveModelPath('/skills/skill-creator/SKILL.md', ctx, 'read')).toEqual({ store: 'skill', skill: 'skill-creator', inner: 'SKILL.md' });
    expect(resolveModelPath('/skills/pdf-filler/x.md', at(''), 'delete')).toEqual({ store: 'skill', skill: 'pdf-filler', inner: 'x.md' });
  });

  it('makes a new skill only by writing its SKILL.md (R7)', () => {
    expect(resolveModelPath('/skills/new-skill/SKILL.md', ctx, 'write')).toEqual({ store: 'skill', skill: 'new-skill', inner: 'SKILL.md' });
    for (const p of ['/skills/new-skill/x.js', '/skills/new-skill/'])
      expect(refusal(() => resolveModelPath(p, ctx, 'write'))).toBe('There is no skill "new-skill" yet: write /skills/new-skill/SKILL.md first, which makes it.');
  });

  it('refuses a skill it does not know, naming those there are (R6)', () => {
    expect(refusal(() => resolveModelPath('/skills/nope/x.md', ctx, 'read'))).toBe('There is no skill "nope". Available skills: pdf-filler, skill-creator');
    expect(refusal(() => resolveModelPath('/skills/nope/x.md', { workDir: '', skills: [], attachments: [] }, 'delete'))).toBe('There is no skill "nope", and no skills are available.');
  });

  it('keeps built-in skills read-only (R8)', () => {
    for (const use of ['write', 'delete'] as const) expect(refusal(() => resolveModelPath('/skills/skill-creator/SKILL.md', ctx, use))).toMatch(/"skill-creator" is a built-in skill, so it can't be changed or deleted/);
  });

  it('refuses a new skill whose name is not a valid one (R9)', () => {
    expect(refusal(() => resolveModelPath('/skills/Bad_Name/SKILL.md', ctx, 'write'))).toMatch(/^"Bad_Name" can't be the folder name of a skill\. Use only lowercase letters, digits and hyphens/);
  });

  it('leaves deleting a skill to the user (R13)', () => {
    for (const p of ['/skills/pdf-filler/SKILL.md', '/skills/pdf-filler/', '/skills/pdf-filler']) expect(refusal(() => resolveModelPath(p, ctx, 'delete'))).toMatch(/^Only the user deletes a skill, in Settings → Skills/);
  });

  it('refuses a folder, pointing to list_files', () => {
    expect(refusal(() => resolveModelPath('/skills/', ctx, 'read'))).toMatch(/pattern "\/skills\/\*\*"/);
    expect(refusal(() => resolveModelPath('/skills/pdf-filler', ctx, 'read'))).toMatch(/pattern "\/skills\/pdf-filler\/\*\*"/);
  });
});

describe('paths refused anywhere', () => {
  it('refuses a top other than /user and /skills, telling both (R1)', () => {
    expect(refusal(() => resolveModelPath('/index.html', ctx, 'read'))).toBe('"/index.html" is not a place file tools reach. This conversation\'s files are at /user/todo-app/… (a relative path starts there), and each skill is at /skills/<name>/….');
    expect(refusal(() => resolveModelPath('/foo/x', at(''), 'write'))).toMatch(/no working folder yet: write, copy or fetch its first file into \/user\/<folder>\/<path> to make it\.$/);
    expect(refusal(() => resolveModelPath('/', ctx, 'read'))).toMatch(/is not a place file tools reach/);
  });

  it('refuses "..", drive letters, and paths too deep or long (R10)', () => {
    for (const p of ['../x.md', '/user/todo-app/../other/x.md', '/skills/pdf-filler/../../user/x', 'C:\\x.md', '/user/todo-app/a/C:/x'])
      expect(refusal(() => resolveModelPath(p, ctx, 'write'))).toMatch(/has a "\.\." or drive-letter part/);
    // The working folder's own folders count, as in the Files tab
    expect(refusal(() => resolveModelPath('a/b/c/d/e/f/g/x.md', ctx, 'write'))).toMatch(/^"\/user\/todo-app\/a\/b\/c\/d\/e\/f\/g\/x\.md" is too deep/);
    expect(resolveModelPath('a/b/c/d/e/f/x.md', ctx, 'write')).toEqual({ store: 'work', inner: 'a/b/c/d/e/f/x.md' });
    expect(refusal(() => resolveModelPath(`/skills/pdf-filler/${'x'.repeat(201)}.md`, ctx, 'write'))).toMatch(/^"\/skills\/pdf-filler\/x+\.md" is too deep/);
  });

  it('refuses no path', () => {
    expect(refusal(() => resolveModelPath('  ', ctx, 'read'))).toMatch(/^No path given/);
  });
});

describe('isSkillPath', () => {
  it('tells /skills paths as resolveModelPath reads them', () => {
    for (const p of ['/skills/x/SKILL.md', ' /Skills/x', '\\skills\\x\\a.js', '//skills/x', '/./skills/x', '/skills']) expect(isSkillPath(p)).toBe(true);
    for (const p of ['skills/x/SKILL.md', '/user/todo-app/skills/x', '/skillsx/a', '']) expect(isSkillPath(p)).toBe(false);
  });

  it('holds for every path resolved into a skill', () => {
    for (const p of ['/skills/pdf-filler/a.js', '//skills//pdf-filler/a.js', '/./Skills/pdf-filler/a.js', '\\skills/pdf-filler/a.js']) {
      expect(resolveModelPath(p, ctx, 'write').store).toBe('skill');
      expect(isSkillPath(p)).toBe(true);
    }
  });
});

describe('skillMdOf', () => {
  it('names the skill whose SKILL.md a path names, as resolveModelPath reads it', () => {
    for (const p of ['/skills/notes/SKILL.md', ' /Skills//notes/skill.md', '\\skills\\notes\\SKILL.md']) expect(skillMdOf(p)).toBe('notes');
    for (const p of ['/skills/notes/ref/SKILL.md', 'skills/notes/SKILL.md', '/user/notes/SKILL.md', '/skills/notes/a.md', '/skills/SKILL.md']) expect(skillMdOf(p)).toBeUndefined();
  });
});

describe('the paths a model sees', () => {
  it('puts files of the Files tab under /user and skills\' under /skills', () => {
    expect(userPath('todo-app/js/app.js')).toBe('/user/todo-app/js/app.js');
    expect(userPath('todo-app/')).toBe('/user/todo-app/');
    expect(skillPath('pdf-filler', 'scripts/fill.js')).toBe('/skills/pdf-filler/scripts/fill.js');
  });
});

describe('the conversation\'s files outside its working folder', () => {
  it('are named in the order they came, a name in use numbered, and keep their names as more come', () => {
    expect(attachmentNames(['photo.png', 'notes.md', 'Photo.png', 'photo.png', 'photo (2).png', 'README'])).toEqual(['photo.png', 'notes.md', 'Photo (2).png', 'photo (3).png', 'photo (2) (2).png', 'README']);
    expect(attachmentNames(['photo.png', 'Photo.PNG'])).toEqual(['photo.png', 'Photo (2).PNG']);
    expect(attachmentNames(['a.png', 'a.png', 'b.md']).slice(0, 2)).toEqual(attachmentNames(['a.png', 'a.png']));
  });

  it('are read and copied by their names in /attachments/; never written, deleted or moved', () => {
    for (const dir of ['todo-app/', '']) expect(resolveModelPath('/attachments/Photo.png', at(dir), 'read')).toEqual({ store: 'attachment', id: 'p1' });
    expect(resolveModelPath('/attachments/photo (2).png', ctx, 'read')).toEqual({ store: 'attachment', id: 'p2' });
    for (const name of ['photo.png', 'photo (2).png'])
      expect(refusal(() => resolveModelPath(`/attachments/${name}`, ctx, 'move'))).toMatch(/is read-only, so it can't be moved: copy it into the working folder with move_file and copy: true/);
    expect(refusal(() => resolveModelPath('/attachments/photo.png', ctx, 'write'))).toMatch(/read-only: to change it, copy it into the working folder/);
    expect(refusal(() => resolveModelPath('/attachments/photo.png', ctx, 'delete'))).toMatch(/read-only/);
    expect(refusal(() => resolveModelPath('/attachments/x.png', ctx, 'read'))).toBe('There is no "/attachments/x.png": list_files with the pattern "/attachments/*" lists this conversation\'s files outside its working folder.');
    expect(refusal(() => resolveModelPath('/attachments/x.png', { ...ctx, attachments: [] }, 'read'))).toMatch(/has no files outside its working folder/);
    expect(refusal(() => resolveModelPath('/attachments/', ctx, 'read'))).toMatch(/is a folder/);
    expect(resolveModelGlob('/attachments/*.png', '', 'list')).toEqual({ store: 'attachments', glob: '/attachments/*.png' });
  });
});

describe('globs of list_files and search_files', () => {
  it('looks through the working folder, a relative glob starting there', () => {
    expect(resolveModelGlob('**/*.js', 'todo-app/', 'list')).toEqual({ store: 'work', glob: '/user/todo-app/**/*.js' });
    expect(resolveModelGlob('', 'todo-app/', 'list')).toEqual({ store: 'work', glob: '/user/todo-app/**' });
    expect(resolveModelGlob('/user/**', 'todo-app/', 'list')).toEqual({ store: 'work', glob: '/user/**' });
    expect(resolveModelGlob('/user/todo-app/css/*', 'todo-app/', 'list')).toEqual({ store: 'work', glob: '/user/todo-app/css/*' });
    expect(resolveModelGlob('/user/projects/*/x', 'projects/todo/', 'list')).toEqual({ store: 'work', glob: '/user/projects/*/x' });
  });

  it('looks through every skill for a glob in /skills', () => {
    expect(resolveModelGlob('/skills/*/SKILL.md', '', 'list')).toEqual({ store: 'skills', glob: '/skills/*/SKILL.md' });
  });

  it('lists the top as `ls /` does, never their files; a search of the top is refused', () => {
    for (const g of ['/', '/*', '/**', ' //** ']) for (const dir of ['todo-app/', '']) expect(resolveModelGlob(g, dir, 'list')).toEqual({ store: 'top' });
    expect(refusal(() => resolveModelGlob('/**', 'todo-app/', 'search'))).toMatch(/is not a place file tools reach/);
    expect(refusal(() => resolveModelGlob('/*.md', 'todo-app/', 'list'))).toMatch(/is not a place file tools reach/);
  });

  it('refuses another folder under /user, a glob outside both, "..", and the working folder before it exists', () => {
    expect(refusal(() => resolveModelGlob('/user/other/**', 'todo-app/', 'list'))).toMatch(/outside this conversation's working folder/);
    expect(refusal(() => resolveModelGlob('/user/projects/other/**', 'projects/todo/', 'list'))).toMatch(/outside this conversation's working folder/);
    expect(refusal(() => resolveModelGlob('/etc/*', 'todo-app/', 'list'))).toMatch(/is not a place file tools reach/);
    expect(refusal(() => resolveModelGlob('../**', 'todo-app/', 'list'))).toMatch(/drive-letter part/);
    expect(refusal(() => resolveModelGlob('**', '', 'list'))).toMatch(/no working folder yet/);
    expect(refusal(() => resolveModelGlob('/user/**', '', 'list'))).toMatch(/no working folder yet/);
  });
});
