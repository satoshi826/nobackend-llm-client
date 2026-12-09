import { resolveModelGlob, userPath } from '../../../lib/model-path';
import { accessNote, whoseNote } from '../../../lib/file-access';
import type { Tool } from '../../../lib/tools/types';
import { t } from '../messages';
import { obj, str, type ToolContext } from './context';
import { checkGlob, emptyStore, globbed, globSource, noFileMatches, outsideFiles } from './glob';
import { FILE_TOOLS_DEFAULT, LIST_FILES } from './names';
import { scaled } from '../../../lib/tools/caps';

/** Paths listed at most, for a large context (lib/tools/caps.ts) */
const MAX_LISTED = 500;

/**
 * The top's folders, as `ls /` lists them, each with what it holds and, where it is not plain, how it may be
 * changed: the working folder (none yet: how the first file makes it), /skills, and /attachments when the
 * conversation has files outside the working folder, counted by whose they are
 */
async function topList(c: ToolContext): Promise<string> {
  const { deps } = c;
  const dir = deps.workDir();
  const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
  const outside = outsideFiles(c);
  const whose = [...new Set(outside.map((e) => e.relation))].map((r) => `${outside.filter((e) => e.relation === r).length} ${whoseNote(r)}`);
  const lines = [
    ...(dir ? [`${userPath(dir)} (${count((await deps.list()).length, 'file')})`] : []),
    `/skills/ (${count(deps.skills.list().length, 'skill')}, writing asks the user)`,
    ...(outside.length ? [`/attachments/ (${count(outside.length, 'file')}: ${whose.join(', ')})`] : [])
  ];
  const next = dir
    ? `List what one holds with a glob in it, e.g. "${userPath(dir)}**" or "/skills/*/SKILL.md".`
    : 'This conversation has no working folder yet: write, copy or fetch its first file into /user/<folder>/<path> to make it.';
  return `${lines.join('\n')}\n${next}`;
}

export const listTool = (c: ToolContext): Tool<{ pattern: string }> => ({
  name: LIST_FILES,
  label: t('tool.list'),
  description:
    'List the files whose path matches a glob, with their types and sizes. "**" matches across folders, "*" within one (e.g. "**/*.js", "/skills/*/SKILL.md"); "/" lists the places file tools reach.',
  parameters: { type: 'object', properties: { pattern: { type: 'string', description: `Optional; default ${c.hasFolder ? '"**" (every file in the working folder)' : '"/"'}.` } } },
  risk: 'read',
  defaultPermission: FILE_TOOLS_DEFAULT,
  parallel: true,
  summarize: (i) => i.pattern,
  prepare(raw) {
    const pattern = str(obj(raw), 'pattern').trim() || (c.hasFolder ? '**' : '/');
    checkGlob(pattern);
    return { pattern };
  },
  async execute(i) {
    const g = resolveModelGlob(i.pattern, c.deps.workDir(), 'list');
    if (g.store === 'top') return { content: await topList(c) };
    const { store, glob, all } = await globbed(c, g);
    if (!all.length) return { content: emptyStore(store) };
    const re = new RegExp(globSource(glob), 'i');
    const found = all.filter((e) => re.test(e.path)).sort((a, b) => a.path.localeCompare(b.path));
    if (!found.length) return { content: noFileMatches(all, glob) };
    // Each file marked where it differs from its place (lib/file-access.ts)
    const max = scaled(MAX_LISTED, c.scale, 50);
    const lines = found.slice(0, max).map((e) => `${e.path} (${[e.mime, `${e.bytes} bytes`, accessNote(e.relation)].filter(Boolean).join(', ')})`);
    const more = found.length > max ? `\n[${found.length - max} more; narrow the pattern]` : '';
    return { content: lines.join('\n') + more };
  }
});
