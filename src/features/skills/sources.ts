// Files the user picks or drops, at their paths: a folder's files under its name ('my-skill/scripts/a.js')
import type { ImportSource } from '../../lib/skills/package';

/** Entries read from a dropped folder at most (a skill has far fewer; lib/skills/package.ts refuses more) */
const MAX_WALK = 2000;

/** Files from a file or folder picker (a folder picker gives each file its path inside the folder) */
export const pickedSources = (files: FileList | File[]): ImportSource[] => [...files].map((file) => ({ path: file.webkitRelativePath || file.name, file }));

/** Files and folders dropped, read through their entries (must be called while the drop event is handled) */
export function droppedSources(dt: DataTransfer): Promise<ImportSource[]> {
  // The entries must be taken before anything is awaited: the drop's data is gone after the event
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => !!e);
  if (!entries.length) return Promise.resolve(pickedSources(dt.files));
  return walk(entries);
}

// An entry says which kind it is
const isFile = (e: FileSystemEntry): e is FileSystemFileEntry => e.isFile;
const isDirectory = (e: FileSystemEntry): e is FileSystemDirectoryEntry => e.isDirectory;
const fileOf = (e: FileSystemFileEntry) => new Promise<File>((resolve, reject) => e.file(resolve, reject));

async function walk(entries: FileSystemEntry[]): Promise<ImportSource[]> {
  const out: ImportSource[] = [];
  const queue = [...entries];
  for (let e = queue.shift(); e && out.length < MAX_WALK; e = queue.shift()) {
    if (isFile(e)) {
      out.push({ path: e.fullPath.replace(/^\//, ''), file: await fileOf(e) });
    } else if (isDirectory(e)) {
      const reader = e.createReader();
      // A folder's entries come a batch at a time, until an empty one
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        queue.push(...batch);
      }
    }
  }
  return out;
}
