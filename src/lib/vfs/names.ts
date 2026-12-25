// Names of files and folders: compared in NFC with case folded (as macOS and Windows compare them, so one name never
// becomes two on a disk or in a zip), and only names every disk takes. And how large a file may be.

/** Upper bound for one file's bytes: none larger comes in, is opened, or is written by a script or a file tool */
export const MAX_FILE_BYTES = 30 * 1024 * 1024;

/** The form names and paths are compared in */
export const pathKey = (path: string): string => path.normalize('NFC').toLowerCase();

/** Characters no name may hold: Windows refuses them, and `/` and `\` separate folders */
// oxlint-disable-next-line no-control-regex -- control characters are among what it finds
const FORBIDDEN = /["*:<>?|/\\\u0000-\u001f\u007f]/;
const FORBIDDEN_ALL = new RegExp(FORBIDDEN.source, 'g');
/** Names Windows reserves for devices, with or without an extension ('con', 'NUL.txt', 'com1') */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.[^.]*)?$/i;

/** Why a name is not one every disk takes, or null */
export function nameProblem(name: string): 'empty' | 'char' | 'end' | 'reserved' | null {
  if (!name || name === '.' || name === '..') return 'empty';
  if (FORBIDDEN.test(name)) return 'char';
  if (/[. ]$/.test(name)) return 'end';
  if (RESERVED.test(name)) return 'reserved';
  return null;
}

/** A name every disk takes, made from one that may not be (what comes in from elsewhere): forbidden characters as `_` */
export function portableName(name: string): string {
  const s = name.replace(FORBIDDEN_ALL, '_').replace(/[. ]+$/, '');
  if (!s) return '_';
  return RESERVED.test(s) ? s.replace(/^[^.]*/, (base) => `${base}_`) : s;
}
