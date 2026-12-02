// The globs of list_files and search_files, and the files they look through
import type { FileEntry } from '../../../lib/db/catalog';
import { baseName, folderOf, pathKey } from '../../../lib/paths';
import { attachmentPath, skillPath, workRelation, type ModelGlob } from '../../../lib/model-path';
import { SKILL_MD } from '../../../lib/skills/files';
import type { Relation } from '../../../lib/file-access';
import { TranslatedError } from '../../../lib/i18n';
import { t } from '../messages';
import type { ToolContext } from './context';
import type { FolderEntry } from './types';

/** A glob ('**\/*.js', 'css/*.{css,scss}', 'src/?.ts') as a RegExp source for whole paths, case folded by the caller: '**' crosses folders, '*' and '?' do not */
export function globSource(glob: string): string {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      // '**/' matches no folder too
      out += glob[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += glob[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else if (c === '{') out += '(?:';
    else if (c === '}') out += ')';
    else if (c === ',' && glob.lastIndexOf('{', i) > glob.lastIndexOf('}', i)) out += '|';
    else out += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return `^${out}$`;
}

/** A glob the model gave, refused when it does not make a pattern (an unclosed "{", say) */
export function checkGlob(glob: string) {
  try {
    new RegExp(globSource(glob));
  } catch {
    throw new TranslatedError(() => t('tool.badGlob', { glob }));
  }
}

/** A file listed: its path as the model sees it, and its relation to the conversation */
export interface Listed extends FolderEntry {
  relation: Relation;
}

/** What a model is told when a glob matches none of the files it looks through: how many there are, and the usual miss */
export function noFileMatches(all: Listed[], glob: string): string {
  // "*.js" for files in subfolders
  const deeper = `${folderOf(glob)}**/${baseName(glob)}`;
  const crosses = glob.includes('*') && !glob.includes('**') && all.some((e) => new RegExp(globSource(deeper), 'i').test(e.path));
  const hint = crosses ? `; "*" does not cross folders: try ${JSON.stringify(deeper)}` : '';
  return `No files match ${JSON.stringify(glob)} (there ${all.length === 1 ? 'is 1 file' : `are ${all.length} files`} where it looks${hint}).`;
}

/** Every file of the skills' folders, at the paths the model sees */
const skillFiles = ({ deps }: ToolContext): Listed[] =>
  deps.skills
    .list()
    .flatMap((s) =>
      deps.skills.files(s.name).map((f) => ({ path: skillPath(s.name, f.path), mime: f.mime, bytes: f.bytes, relation: s.builtin ? 'builtin' : pathKey(f.path) === pathKey(SKILL_MD) ? 'skillMd' : 'skill' }) as const)
    );

/** The conversation's files outside the working folder, at the paths the model sees */
export const outsideFiles = ({ deps }: ToolContext): (Listed & { file: FileEntry })[] =>
  deps.attachments().files.map((a) => ({ path: attachmentPath(a.name), mime: a.file.mime, bytes: a.file.bytes, relation: a.own ? 'own' : 'attached', file: a.file }) as const);

/** The files a glob looks through, at the paths the model sees, and the glob over those paths */
export async function globbed(c: ToolContext, g: ModelGlob): Promise<ModelGlob & { all: Listed[] }> {
  const all = g.store === 'work' ? (await c.deps.list()).map((e) => ({ ...e, path: c.workPath(e.path), relation: workRelation(e.path) })) : g.store === 'skills' ? skillFiles(c) : outsideFiles(c);
  return { ...g, all };
}

/** What a list or search is told when the place its glob looks in has no files */
export const emptyStore = (store: ModelGlob['store']) =>
  store === 'work' ? 'The working folder is empty.' : store === 'skills' ? 'There are no skills.' : 'This conversation has no files outside its working folder.';
