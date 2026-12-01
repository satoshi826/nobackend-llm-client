import { cleanFileName, extOf, extOfMime, isTextMime, pathKey } from '../../../lib/paths';
import { isSkillPath, skillPath, userPath, type PathFor } from '../../../lib/model-path';
import { skillMdFor } from '../../../lib/skills/skill';
import type { Tool } from '../../../lib/tools/types';
import { TranslatedError } from '../../../lib/i18n';
import { t } from '../messages';
import { details, isAbsolute, isSkillMd, obj, requirePath, str, textFound, type Found, type ToolContext } from './context';
import { FILE_TOOLS_DEFAULT, MOVE_FILE } from './names';
import type { PlannedChange } from './types';

type MoveInput = { path: string; to: string; copy: boolean };

/**
 * What move_file moves or copies and where, else why it cannot: the file, whether it is text, its new path in the
 * destination's store (to; rest: the path taken without the folder's name in front) and as the model sees it
 * (shown), and whether a copy replaces a file there
 */
async function moving(c: ToolContext, i: MoveInput): Promise<{ src: Found; text: boolean; dest: PathFor<'write'>; to: string; rest?: string; shown: string; replaces: boolean }> {
  const src = await c.find(i.path, i.copy ? 'read' : 'move');
  const dest = c.where(i.to, 'write');
  const sameSkill = src.store === 'skill' && dest.store === 'skill' && src.skill === dest.skill;
  if (!i.copy && !(src.store === 'work' && dest.store === 'work') && !sameSkill) throw new TranslatedError(() => t('tool.crossMove'));
  const text = textFound(src);
  if (dest.store === 'skill') {
    const shown = skillPath(dest.skill, dest.inner);
    const there = c.deps.skills.files(dest.skill).find((f) => pathKey(f.path) === pathKey(dest.inner));
    if (there && !i.copy) throw new TranslatedError(() => t('tool.moveTaken', { name: shown }));
    if (there && isTextMime(there.mime) !== text) throw new TranslatedError(() => t('tool.otherKind', { name: shown, mime: there.mime }));
    return { src, text, dest, to: dest.inner, shown, replaces: !!there };
  }
  // A path given without an extension keeps the file's type; one that is not text keeps its type whatever is given
  const ext = extOf(src.file.path) || (text ? 'md' : extOfMime(src.file.mime));
  const asked = cleanFileName(dest.inner, ext);
  const rest = isAbsolute(i.to) ? undefined : await c.withoutFolderName(asked);
  const to = rest ?? asked;
  if (!text && extOf(to) !== ext && extOf(to) !== extOfMime(src.file.mime)) throw new TranslatedError(() => t('tool.keepsType', { name: to, ext }));
  return { src, text, dest, to, rest, shown: userPath((c.deps.workDir() || dest.makes) + to), replaces: i.copy && !!(await c.deps.at(to)) };
}

export const moveTool = (c: ToolContext): Tool<MoveInput> => ({
  name: MOVE_FILE,
  label: t('tool.move'),
  description:
    'Rename a file, or move it into another folder, within the working folder or within one skill; with copy: true, copy it instead, also from a skill or /attachments/ into the working folder, or into a skill.',
  parameters: {
    type: 'object',
    properties: {
      path: c.PATH,
      to: { type: 'string', description: 'Its new path, in the same forms as path; missing folders are made.' },
      copy: { type: 'boolean', description: 'Optional. true to copy it, keeping the original.' }
    },
    required: ['path', 'to']
  },
  risk: 'write',
  defaultPermission: FILE_TOOLS_DEFAULT,
  alwaysAsk: (i) => isSkillPath(i.path) || isSkillPath(i.to),
  summarize: (i) => `${i.path} → ${i.to}`,
  prepare(raw) {
    const r = obj(raw);
    const path = requirePath(r);
    const to = str(r, 'to').trim();
    if (!to) throw new TranslatedError(() => t('tool.missingTo'));
    const copy = r.copy === true;
    if (isAbsolute(path)) c.where(path, copy ? 'read' : 'move');
    c.where(to, 'write');
    return { path, to, copy };
  },
  async plan(i): Promise<PlannedChange> {
    const mv = await moving(c, i);
    if (i.copy && mv.text && mv.dest.store === 'skill' && isSkillMd(mv.dest.inner)) skillMdFor(mv.dest.skill, await c.textOf(mv.src));
    return { kind: i.copy ? 'copy' : 'move', from: mv.src.path, to: mv.shown, bytes: mv.src.file.bytes, replaces: mv.replaces, ...(mv.text ? { text: () => c.textOf(mv.src) } : {}) };
  },
  async execute(i) {
    const { deps } = c;
    const { src, dest, text, to, rest, shown: shownTo } = await moving(c, i);
    const data = async () =>
      src.store === 'work' ? (text ? deps.text(src.file) : deps.bytes(src.file)) : ((await deps.skills.read(src.skill, src.file.path)) ?? '');
    if (dest.store === 'skill') {
      if (!i.copy) {
        await deps.skills.move(dest.skill, src.file.path, to);
        return { content: `Moved ${JSON.stringify(src.path)} to ${JSON.stringify(shownTo)}.`, details: { name: shownTo } };
      }
      const d = await data();
      if (isSkillMd(to)) skillMdFor(dest.skill, typeof d === 'string' ? d : await d.text());
      await deps.skills.write(dest.skill, to, d);
      return { content: `Copied ${JSON.stringify(src.path)} to ${JSON.stringify(shownTo)}.`, details: { name: shownTo } };
    }
    const taken = rest ? c.takenAs(rest) : '';
    // A move from a skill into the working folder was refused
    if (i.copy || src.store === 'skill') {
      // A copy of a file from outside the conversation is from outside too
      const { file: u } = await deps.write(to, await data(), dest.makes, src.store === 'work' ? src.file.origin : undefined);
      return { content: `Copied ${JSON.stringify(src.path)} to ${c.shown(u)}.${taken}`, details: details(u) };
    }
    const f = src.file;
    const u = await deps.move(f.id, to);
    return { content: `Moved ${JSON.stringify(src.path)} to ${c.shown(u)}. Pages that refer to it by its old path need editing.${taken}`, details: details(u) };
  }
});
