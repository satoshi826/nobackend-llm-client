// What changed and is not in a copy of the data yet (state/mirror.ts, state/folder-copy.ts), kept in localStorage: the
// page can go at any moment, and the next start writes what is on the list
import { readStored, writeStored } from '../lib/db/mirror';
import { stringsOf } from '../lib/parse';

export function unwrittenNames(key: string) {
  const waiting = new Set(stringsOf(readStored(key)));
  /** Being written: on the kept list until they are */
  const writing = new Set<string>();
  const keep = () => {
    const names = new Set([...writing, ...waiting]);
    try {
      writeStored(key, names.size ? [...names] : null);
    } catch {
      /* no localStorage: kept in memory only */
    }
  };
  return {
    /** Those waiting to be written */
    waiting: (): string[] => [...waiting],
    add(names: Iterable<string>) {
      const before = waiting.size;
      for (const n of names) waiting.add(n);
      // Kept only when one is added: a reply streaming into one message adds none
      if (waiting.size !== before) keep();
    },
    /** Runs `write`, which writes these: one that changes meanwhile waits again, and all of them when it fails */
    async write<T>(names: Iterable<string>, write: () => Promise<T>): Promise<T> {
      const taken = [...names];
      for (const n of taken) {
        waiting.delete(n);
        writing.add(n);
      }
      try {
        const done = await write();
        for (const n of taken) writing.delete(n);
        keep();
        return done;
      } catch (e) {
        for (const n of taken) {
          writing.delete(n);
          waiting.add(n);
        }
        throw e;
      }
    },
    /** The copy goes, or all data came from it: nothing is left to write */
    clear() {
      waiting.clear();
      writing.clear();
      keep();
    }
  };
}
