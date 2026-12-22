import { cleanFileName, isTextMime } from '../../../lib/paths';
import { skillPath, userPath, type ModelPath } from '../../../lib/model-path';
import { skillMdFor } from '../../../lib/skills/skill';
import type { Tool } from '../../../lib/tools/types';
import { t } from '../messages';
import { changed, details, isAbsolute, isSkillMd, pathTool, refetchNote, SANDBOX_WEB, skillFile, skillText, type ToolContext } from './context';
import { args, string } from '../../../lib/tools/args';
import { FILE_TOOLS_DEFAULT, WRITE_FILE } from './names';

type SkillAt = Extract<ModelPath, { store: 'skill' }>;

/** write_file in a skill's folder: SKILL.md saves the skill (made when new), any other path a text file of it */
async function writeSkill(c: ToolContext, w: SkillAt, content: string) {
  const path = skillPath(w.skill, w.inner);
  const had = skillFile(c.deps.skills, w.skill, w.inner);
  await c.deps.skills.write(w.skill, w.inner, content);
  const bytes = new Blob([content]).size;
  const saved = !had
    ? isSkillMd(w.inner)
      ? `Created the skill ${JSON.stringify(w.skill)}: ${JSON.stringify(path)} (${bytes} bytes). The user sees it in Settings → Skills.`
      : `Created ${JSON.stringify(path)} (${bytes} bytes).`
    : `Replaced the text of ${JSON.stringify(path)} (${bytes} bytes).`;
  return { content: saved + (await c.syntaxNote(path, content)), details: { name: path } };
}

/**
 * write_file. refetch: a GET a site refuses is fetched again through the app. A page that uses the model (the page API,
 * Settings → Running code) is the skill page-api's, listed while that is on
 */
export const writeTool = (c: ToolContext, refetch: boolean): Tool<{ path: string; content: string }> => pathTool(c, 'write', {
  name: WRITE_FILE,
  label: t('tool.create'),
  description: [
    'Create a text file, or replace the whole text of one. Use it for what the user will keep (a report, notes, a translation, a table, code, a page) or an answer too long for a chat message; answer short questions in the chat. To change part of a file, use edit_file. Write documents in Markdown (.md) unless another format fits better.',
    [
      'An .html or .svg file opens as a page, in a sandbox:',
      '- It loads the other files of its site by relative path (CSS, JavaScript modules, images). The site is the nearest folder above the page with an index.html, else its own folder, so put index.html at the top of a multi-file page.',
      `- From the web (scripts, fonts, APIs) it loads from ${SANDBOX_WEB}.${refetchNote(refetch)}`,
      '- Its localStorage is kept in localStorage.json at the top of its site, a JSON object of strings you can read and edit. IndexedDB and cookies are not available.'
    ].join('\n'),
    'To show the user a file in your answer, put a link to it alone on its line, as [Report](report.html): it shows as a card of the file.'
  ].join('\n\n'),
  args: args(WRITE_FILE, {
    path: string({ description: "The file's path, with an extension." }),
    content: string({ description: 'The whole text of the file.' })
  }),
  risk: 'write',
  defaultPermission: FILE_TOOLS_DEFAULT,
  prepare({ path, content }, w) {
    // Refused before the user is asked: a SKILL.md that would not make its skill
    if (w.store === 'skill' && isSkillMd(w.inner)) skillMdFor(w.skill, content);
    return { path, content };
  },
  async plan(i) {
    const w = c.where(i.path, 'write');
    if (w.store === 'skill') {
      // A file of bytes there becomes this text, as on a disk
      const had = skillFile(c.deps.skills, w.skill, w.inner);
      const before = had ? (isTextMime(had.mime) ? await skillText(c.deps.skills, w.skill, had.path) : `[${had.bytes} bytes]`) : null;
      return c.textPlan(skillPath(w.skill, w.inner), before, i.content, isSkillMd(w.inner) ? w.skill : undefined);
    }
    const asked = cleanFileName(w.inner);
    const path = (isAbsolute(i.path) ? undefined : await c.withoutFolderName(asked)) ?? asked;
    const f = await c.deps.at(path);
    // A file of bytes there becomes this text, as on a disk
    const before = f ? (f.kind === 'text' ? await c.deps.text(f) : `[${f.bytes} bytes]`) : null;
    return c.textPlan(userPath((c.deps.workDir() || w.makes) + path), before, i.content);
  },
  async execute(i) {
    const w = c.where(i.path, 'write');
    if (w.store === 'skill') return writeSkill(c, w, i.content);
    const asked = cleanFileName(w.inner);
    const rest = isAbsolute(i.path) ? undefined : await c.withoutFolderName(asked);
    const { file: f, replaced, unchanged } = await c.deps.write(rest ?? asked, i.content, w.makes);
    const saved = unchanged
      ? `${c.shown(f)} (${f.bytes} bytes) has this text already: nothing changed.`
      : replaced
      ? `Replaced the text of ${c.shown(f)} (${f.bytes} bytes).`
      : `Created ${c.shown(f)} (${f.bytes} bytes). The user sees it as a file card: tell them briefly what it holds instead of repeating it.`;
    return { content: saved + (rest ? c.takenAs(rest) : '') + (await c.syntaxNote(c.pathOf(f), i.content)), details: unchanged ? details(f) : changed(f) };
  }
});
