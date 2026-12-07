import { cleanFileName, isTextMime, pathKey } from '../../../lib/paths';
import { skillPath, userPath, type ModelPath } from '../../../lib/model-path';
import { skillMdFor } from '../../../lib/skills/skill';
import type { Tool } from '../../../lib/tools/types';
import type { SandboxReach } from '../../../lib/sandbox/client';
import { t } from '../messages';
import { allowedSites, details, isAbsolute, isSkillMd, obj, requirePath, str, type ToolContext } from './context';
import { FILE_TOOLS_DEFAULT, WRITE_FILE } from './names';
import { notText } from './variant';

/**
 * What a page the user shows may call in a build with the experimental page API (VITE_EXPERIMENTAL_PAGE_API), for
 * the model writing it; web: with a relay, its fetch reaches https addresses
 */
const pageApiNote = (web: boolean) =>
  ` In this build a page the user opens (not one preview_page shows) also has window.nbl, whose calls return promises: nbl.files.list(), nbl.files.read(path) (text, a Blob, or null) and nbl.files.write(path, text) for the files of its site (paths from the site's top), and nbl.chat(prompt, { system }) for the text of one model answer (no tools)${web ? '; and its fetch() makes GET requests to https addresses the user allows' : ''}.`;

/** What a page in the sandbox loads besides its site's files, as its network lets it (Settings → Running code) */
const pageReach = (reach: SandboxReach) =>
  reach === 'none'
    ? ' with no network: it loads the files of its site by relative path (CSS, JavaScript modules, images), not CDN scripts, web fonts or other addresses.'
    : `: it loads the files of its site by relative path (CSS, JavaScript modules, images), and ${reach === 'web' ? 'any https address (CDN scripts, web fonts, APIs).' : `from the web ${allowedSites(reach)}; a request to another site is blocked, and the user is asked whether to allow it.`}`;

/** write_file in a skill's folder: SKILL.md saves the skill (made when new), any other path a text file of it */
async function writeSkill(c: ToolContext, w: Extract<ModelPath, { store: 'skill' }>, content: string) {
  const path = skillPath(w.skill, w.inner);
  const had = c.deps.skills.files(w.skill).find((f) => pathKey(f.path) === pathKey(w.inner));
  if (had && !isTextMime(had.mime)) throw notText(path, had.mime);
  await c.deps.skills.write(w.skill, w.inner, content);
  const bytes = new Blob([content]).size;
  const saved = !had
    ? isSkillMd(w.inner)
      ? `Created the skill ${JSON.stringify(w.skill)}: ${JSON.stringify(path)} (${bytes} bytes). The user sees it in Settings → Skills.`
      : `Created ${JSON.stringify(path)} (${bytes} bytes).`
    : `Replaced the text of ${JSON.stringify(path)} (${bytes} bytes).`;
  return { content: saved + (await c.syntaxNote(path, content)), details: { name: path } };
}

/** write_file. reach: what pages reach; pageApi: the build gives shown pages the experimental page API (web: with a relay) */
export const writeTool = (c: ToolContext, reach: SandboxReach, pageApi: { web: boolean } | undefined): Tool<{ path: string; content: string }> => ({
  name: WRITE_FILE,
  label: t('tool.create'),
  description: `Write a text file: a new file, or the whole new text of one there is. Use it for a document or deliverable the user asks for (a report, notes, a translation, a table, code) or an answer too long for a chat message; answer short questions in the chat.${c.offers('write') ? ' To change part of a file, use edit_file.' : ''} Write Markdown (.md) unless another format fits better. An .html or .svg file opens as a page in a sandbox${pageReach(reach)} Its site is the nearest folder above it with an index.html, else its own folder, so put index.html at the top of a multi-file page. Its localStorage is kept in localStorage.json at the top of its site, a JSON object of strings you can read and edit; IndexedDB and cookies are not available.${pageApi ? pageApiNote(pageApi.web) : ''}`,
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: c.pathParam("The file's path, with an extension", true)
      },
      content: { type: 'string', description: 'The text of the file.' }
    },
    required: ['path', 'content']
  },
  risk: 'write',
  defaultPermission: FILE_TOOLS_DEFAULT,
  alwaysAsk: (i) => c.asks(() => c.where(i.path, 'write').verdict),
  summarize: (i) => i.path,
  prepare(raw) {
    const r = obj(raw);
    // A missing path is the model's slip: told, so it writes the call again, rather than saved as untitled.md
    const path = requirePath(r);
    const content = str(r, 'content');
    // Refused before the user is asked: a path out of reach, and a SKILL.md that would not make its skill
    const w = c.where(path, 'write');
    if (w.store === 'skill' && isSkillMd(w.inner)) skillMdFor(w.skill, content);
    return { path, content };
  },
  async plan(i) {
    const w = c.where(i.path, 'write');
    if (w.store === 'skill') {
      const path = skillPath(w.skill, w.inner);
      const had = c.deps.skills.files(w.skill).find((f) => pathKey(f.path) === pathKey(w.inner));
      if (had && !isTextMime(had.mime)) throw notText(path, had.mime);
      const before = had ? (((await c.deps.skills.read(w.skill, had.path)) as string | undefined) ?? '') : null;
      return c.textPlan(path, before, i.content, isSkillMd(w.inner) ? w.skill : undefined);
    }
    const asked = cleanFileName(w.inner);
    const path = (isAbsolute(i.path) ? undefined : await c.withoutFolderName(asked)) ?? asked;
    const f = await c.deps.at(path);
    if (f && f.kind !== 'text') throw notText(path, f.mime);
    return c.textPlan(userPath((c.deps.workDir() || w.makes) + path), f ? await c.deps.text(f) : null, i.content);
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
    return { content: saved + (rest ? c.takenAs(rest) : '') + (await c.syntaxNote(c.pathOf(f), i.content)), details: details(f) };
  }
});
