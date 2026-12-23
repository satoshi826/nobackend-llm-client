// Paths of files: one namespace across the whole app. A path is a name with folders ('todo-app/js/app.js'); a
// folder's path has a closing '/'. Two paths are the same when they match in NFC with case folded (so 'Todo/' and
// 'todo/' are never two folders, which would collide on a disk or in a zip), a file's path is never another's folder,
// and every name is one every disk takes (lib/vfs/names.ts). Pure functions: what is taken comes in as a PathSpace.
import { TranslatedError } from './i18n';
import { t } from './messages';
import { nameProblem, pathKey, portableName } from './vfs/names';

export { pathKey };

/** Folders a path may hold, and the length of a whole path */
export const MAX_FOLDERS = 7;
export const MAX_PATH = 200;
/** What a folder's path leaves of MAX_PATH for the names inside it */
const NAME_ROOM = 20;

/** Types of text files by extension */
const TEXT_MIME: Record<string, string> = {
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  html: 'text/html',
  htm: 'text/html',
  xml: 'application/xml',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  ts: 'text/x-typescript',
  py: 'text/x-python',
  sh: 'text/x-shellscript',
  css: 'text/css',
  svg: 'image/svg+xml'
};

/** Types of other files by extension (what is not here is told by its bytes) */
const BINARY_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  mov: 'video/quicktime',
  heic: 'image/heic',
  heif: 'image/heif',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  pdf: 'application/pdf',
  zip: 'application/zip',
  gz: 'application/gzip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  woff2: 'font/woff2',
  ttf: 'font/ttf'
};

export function extOf(name: string): string {
  return /\.([a-z0-9]{1,10})$/i.exec(name)?.[1]?.toLowerCase() ?? '';
}

/** A text file's type from its name: its extension's, text/plain for any other */
export function textMimeFromName(name: string): string {
  return TEXT_MIME[extOf(name)] ?? 'text/plain';
}

/** Types outside text/ that hold text: JavaScript (by its older names too, as servers still send it), data and shell scripts */
const TEXT_APPLICATION = new Set([
  'application/javascript',
  'application/x-javascript',
  'application/ecmascript',
  'application/x-ecmascript',
  'application/json',
  'application/x-ndjson',
  'application/xml',
  'application/yaml',
  'application/x-yaml',
  'application/toml',
  'application/sql',
  'application/x-sh',
  'application/x-shellscript'
]);

/**
 * Whether a file of this type holds text (it opens as text, and a model reads it as text): text/*, the application
 * types that are text, and any type in JSON or XML (+json, +xml: SVG, Atom, JSON-LD, ...)
 */
export const isTextMime = (mime: string): boolean => mime.startsWith('text/') || TEXT_APPLICATION.has(mime) || /\+(json|xml)$/.test(mime);

/** The type a name's extension says, when it is a known one */
const mimeFromName = (name: string): string | undefined => TEXT_MIME[extOf(name)] ?? BINARY_MIME[extOf(name)];

/** Bytes looked at to tell text from other data */
export const SNIFF_BYTES = 1 << 20;
/** Upper bound for one file's bytes, as it comes in (from the device, a folder, or written by a script) */
export const MAX_FILE_BYTES = 30 * 1024 * 1024;

/**
 * Bytes as text, when they are UTF-8 with no NUL; else undefined. cut: they are the start of more bytes, so a character
 * cut at their end is not an error. The byte order mark they may begin with stays, as its character
 */
export function asText(bytes: Uint8Array, cut = false): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, { stream: cut });
  } catch {
    return undefined;
  }
}

/** Whether bytes read as UTF-8 text with no NUL (their first SNIFF_BYTES) */
const looksLikeText = async (data: Blob): Promise<boolean> =>
  asText(new Uint8Array(await data.slice(0, SNIFF_BYTES).arrayBuffer()), data.size > SNIFF_BYTES) !== undefined;

/**
 * A file's type where it comes in (a file from the device or the web, one a skill or a script brings): the type it
 * came with, else its extension's, else what its bytes are (text/plain for UTF-8 text with no NUL,
 * application/octet-stream for anything else). A text type is kept only for bytes that read as text
 */
export async function fileMime(path: string, data: Blob, given = ''): Promise<string> {
  const [type = ''] = given.split(';');
  const said = type.trim().toLowerCase();
  const named = said && said !== 'application/octet-stream' ? said : mimeFromName(path);
  if (named && !isTextMime(named)) return named;
  if (await looksLikeText(data)) return named ?? 'text/plain';
  return 'application/octet-stream';
}

/**
 * Types told by their first bytes (at `at`), as the shell's `file` tells them; a container's (zip, ISO media) gives way
 * to a type in it that the name gives (`within`)
 */
const SIGNATURES: { mime: string; bytes: number[]; at?: number; within?: RegExp }[] = [
  { mime: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { mime: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
  { mime: 'image/gif', bytes: [0x47, 0x49, 0x46, 0x38] },
  { mime: 'image/webp', bytes: [0x57, 0x45, 0x42, 0x50], at: 8 },
  { mime: 'image/avif', bytes: [0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66], at: 4 },
  { mime: 'video/mp4', bytes: [0x66, 0x74, 0x79, 0x70], at: 4, within: /^(video\/quicktime|audio\/mp4|image\/(heic|heif))$/ },
  { mime: 'video/webm', bytes: [0x1a, 0x45, 0xdf, 0xa3] },
  { mime: 'audio/wav', bytes: [0x57, 0x41, 0x56, 0x45], at: 8 },
  { mime: 'audio/ogg', bytes: [0x4f, 0x67, 0x67, 0x53] },
  { mime: 'application/pdf', bytes: [0x25, 0x50, 0x44, 0x46, 0x2d] },
  { mime: 'application/zip', bytes: [0x50, 0x4b, 0x03, 0x04], within: /^application\/vnd\.openxmlformats-/ },
  { mime: 'application/gzip', bytes: [0x1f, 0x8b] }
];
/** Types whose bytes say what they are: a name does not give them to bytes that do not */
const SIGNED = new Set(SIGNATURES.map((s) => s.mime));

/**
 * What bytes written at a name are, as on a disk, where a file is what was last written to it: the type their first
 * bytes say (SIGNATURES), else text of the name's type when they read as UTF-8 text with no NUL, else the name's type
 * where bytes cannot say it (a font, an MP3), else application/octet-stream
 */
export function contentMime(name: string, bytes: Uint8Array): string {
  const named = mimeFromName(name);
  const signed = SIGNATURES.find((s) => s.bytes.every((b, i) => bytes[(s.at ?? 0) + i] === b));
  if (signed) return named && signed.within?.test(named) ? named : signed.mime;
  if (asText(bytes) !== undefined) return textMimeFromName(name);
  return named && !isTextMime(named) && !SIGNED.has(named) ? named : 'application/octet-stream';
}

/** The parts of a raw path: NFC, no control characters, `\` as `/`, without empty, `.`, `..` and drive-letter parts */
function pathParts(raw: string): string[] {
  return (
    raw
      // One form for the same text (a Mac gives names in NFD), so names a model writes match names from a disk
      .normalize('NFC')
      // oxlint-disable-next-line no-control-regex -- control characters are what it removes
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .split(/[\\/]/)
      .map((p) => p.trim())
      .filter((p) => p && p !== '.' && p !== '..' && !/^[a-z]:$/i.test(p))
  );
}

/**
 * Refused (a TranslatedError) when a name in a raw path is not one every disk takes; for what the user or a model
 * names, which is refused rather than changed (what comes in from elsewhere is cleaned: cleanFileName)
 */
export function checkNames(raw: string) {
  const bad = pathParts(raw).find((p) => nameProblem(p));
  if (bad !== undefined) throw new TranslatedError(() => t('paths.badName', { name: bad }));
}

/**
 * Clean a folder path ('Site / css' → 'Site/css/'), its names made ones every disk takes; '' when nothing is left.
 * Every part is kept: one too deep or too long (pathFits) is the caller's to refuse
 */
export function cleanFolderName(raw: string): string {
  const parts = pathParts(raw).map((p) => portableName(p.slice(0, 60)));
  return parts.length ? `${parts.join('/')}/` : '';
}

/**
 * Clean a file name coming from a model, a disk or a backup into a path: folders separated by `/` (a `\` counts as
 * one), in NFC, with no empty, `.` or `..` parts and no control characters, and names every disk takes (lib/vfs/names.ts:
 * a character no disk takes as `_`); the last part gets an extension when it has none. Every folder is kept: a path too
 * deep or too long (pathFits) is the caller's to refuse, since dropping a folder would put the file somewhere else,
 * outside the folder it was meant for
 */
export function cleanFileName(raw: string, fallbackExt = 'md'): string {
  const parts = pathParts(raw);
  let name = (parts.pop() ?? '').slice(0, 120) || 'untitled';
  if (!extOf(name)) name = `${name}.${fallbackExt}`;
  return [...parts.map((p) => p.slice(0, 60)), name].map(portableName).join('/');
}

/** The length a path may have: a file's MAX_PATH, a folder's ('a/b/') less, leaving room for a name in it */
const maxLength = (path: string) => (path.endsWith('/') ? MAX_PATH - NAME_ROOM : MAX_PATH);

/** The names in a path ('a/b/' → a, b) */
const namesOf = (path: string) => (path.endsWith('/') ? path.slice(0, -1) : path).split('/');

/**
 * Whether a path may be a file's, or a folder's: at most MAX_FOLDERS folders deep, maxLength characters long, and
 * every name one every disk takes
 */
export const pathFits = (path: string): boolean => path.split('/').length - 1 <= MAX_FOLDERS && path.length <= maxLength(path) && namesOf(path).every((n) => !nameProblem(n));

/**
 * A path that fits (pathFits), else a TranslatedError asking for another name, or a shorter one (shownAs: the path as
 * its reader names it)
 */
export function fitPath(path: string, shownAs = (p: string) => p): string {
  const bad = namesOf(path).find((n) => nameProblem(n));
  if (bad !== undefined) throw new TranslatedError(() => t('paths.badName', { name: bad }));
  if (!pathFits(path)) throw new TranslatedError(() => t('paths.tooLong', { path: shownAs(path), folders: MAX_FOLDERS, max: maxLength(path) }));
  return path;
}

/** The last part of a path: the name to show alone or to download as */
export const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** The folders of a path, with the closing `/` ('' at the top) */
export const folderOf = (path: string): string => path.slice(0, path.lastIndexOf('/') + 1);

/** Whether a path lies inside a folder ('a/b/'; '' holds everything) */
export const isInside = (path: string, folder: string): boolean => pathKey(path).startsWith(pathKey(folder));

const MEDIA_EXT: Record<string, string> = { 'image/png': 'png', 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/avif': 'avif', 'video/mp4': 'mp4', 'video/webm': 'webm' };

/** The extension for an image's or a video's type */
export const extOfMime = (mime: string): string => MEDIA_EXT[mime] ?? (mime.startsWith('video/') ? 'mp4' : 'png');

/** A name from a local time, to the second, for what is made with no name of its own: '20261127-160816.webp' */
export function timeName(at: number, ext: string): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.${ext}`;
}

/** Something that has a path: a file */
export interface PathOwner {
  id: string;
  path: string;
}

/** What is taken, asked by path key: who has a path, and whether a folder holds anything */
export interface PathSpace {
  ownerOf(key: string): string | undefined;
  /** A folder key, with its closing '/' */
  holds(folderKey: string): boolean;
}

/** A PathSpace over a list (the catalog keeps its own) */
export function spaceOf(owners: PathOwner[]): PathSpace {
  const by = new Map<string, string>();
  const folders = new Set<string>();
  for (const o of owners) {
    const k = pathKey(o.path);
    by.set(k, o.id);
    for (let i = k.indexOf('/'); i >= 0; i = k.indexOf('/', i + 1)) folders.add(k.slice(0, i + 1));
  }
  return { ownerOf: (k) => by.get(k), holds: (f) => folders.has(f) };
}

/** The keys of the folders a path lies in, from the top ('a/', 'a/b/') */
function folderKeys(k: string): string[] {
  const out: string[] = [];
  for (let i = k.indexOf('/'); i >= 0; i = k.indexOf('/', i + 1)) out.push(k.slice(0, i + 1));
  return out;
}

/** Whether something may take `path`: no one else has it or keeps things in it, and none of its folders is a file */
export function pathFree(path: string, space: PathSpace, exceptId?: string): boolean {
  const k = pathKey(path);
  const owner = space.ownerOf(k);
  if (owner && owner !== exceptId) return false;
  if (space.holds(`${k}/`)) return false;
  return folderKeys(k).every((f) => {
    const o = space.ownerOf(f.slice(0, -1));
    return !o || o === exceptId;
  });
}

/** `folder` ('todo-app/'), or the first 'todo-app (2)/', ... that holds nothing, is no file's path, and lies in no file */
export function freeFolder(folder: string, space: PathSpace, alsoUsed: (folderKey: string) => boolean = () => false): string {
  const used = (f: string) => {
    const k = pathKey(f);
    return space.holds(k) || !!space.ownerOf(k.slice(0, -1)) || alsoUsed(k) || folderKeys(k.slice(0, -1)).some((a) => !!space.ownerOf(a.slice(0, -1)));
  };
  if (!used(folder)) return folder;
  for (let n = 2; n < 10_000; n++) {
    const next = `${folder.slice(0, -1)} (${n})/`;
    if (!used(next)) return next;
  }
  throw new Error(`No free folder for ${folder}`);
}

/**
 * The folder ('a/b/') something brought into `dir` goes in: `dir`, or, where one of its folders is a file's path, that
 * folder with the first number that is no file's ('x.md/y/' with a file 'x.md' → 'x.md (2)/y/'), since no name inside
 * a file could ever be free. Folders already there are used as they are, so whatever is brought into the same `dir`
 * goes in the same folder
 */
export function freeDir(dir: string, space: PathSpace, exceptId?: string): string {
  const isFile = (p: string) => {
    const owner = space.ownerOf(pathKey(p));
    return !!owner && owner !== exceptId;
  };
  let out = '';
  for (const name of dir.split('/').slice(0, -1)) {
    let next = out + name;
    for (let n = 2; isFile(next); n++) next = `${out}${name} (${n})`;
    out = `${next}/`;
  }
  return out;
}

/**
 * `path`, or the first free 'name (2).ext', 'name (3).ext', ..., in the folder freeDir gives. A path that fits stays
 * within the limit: the number takes its room from the name's own base, never from a folder, and when even that
 * cannot make room it is refused (fitPath)
 */
export function freePath(path: string, space: PathSpace, exceptId?: string): string {
  if (pathFree(path, space, exceptId)) return path;
  const fits = pathFits(path);
  const done = (p: string) => (fits ? fitPath(p) : p);
  const dir = freeDir(folderOf(path), space, exceptId);
  const base = baseName(path);
  const dot = base.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [base.slice(0, dot), base.slice(dot)] : [base, ''];
  if (pathFree(dir + base, space, exceptId)) return done(dir + base);
  for (let n = 2; n < 10_000; n++) {
    const tag = ` (${n})`;
    const room = MAX_PATH - dir.length - tag.length - ext.length;
    const next = `${dir}${fits && stem.length > room ? stem.slice(0, Math.max(1, room)) : stem}${tag}${ext}`;
    if (pathFree(next, space, exceptId)) return done(next);
  }
  throw new Error(`No free path for ${path}`);
}
