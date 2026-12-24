/**
 * What `read` reads, for a list held in memory from then on: read again when `at` (that list, or what it is read by) is
 * another once it is read, so the list is never set back to what was there before a change made while it was read. For
 * a load at the start or after an import; a list that is read again as files change is followFiles' (stored.ts)
 */
export async function readCurrent<T>(at: () => unknown, read: () => Promise<T>): Promise<T> {
  for (;;) {
    const was = at();
    const now = await read();
    if (at() === was) return now;
  }
}
