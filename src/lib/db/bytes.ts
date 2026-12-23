// Bytes in storage (files' contents and thumbnails, skills' files), kept as a Blob.

/**
 * Bytes copied into memory, as they are stored (never the Blob given or read back) and as they are read to be used (at
 * once: before anything else is waited for). To WebKit a Blob of IndexedDB is its record's file, not its bytes:
 * - It stores a slice of a file (a zip's entry, as a backup or a skill's zip is read) as the file alone, and once it
 *   reads the record back from disk (after the browser restarts) it gives the file's first bytes.
 * - It loses the bytes of a Blob read from IndexedDB and put back into it.
 * - A Blob read before its record was written again gives an error, or the new bytes cut to the old size, once the Blob
 *   that was stored is garbage collected.
 */
export const inMemory = async (b: Blob): Promise<Blob> => new Blob([await b.arrayBuffer()], { type: b.type });

/** Stored bytes as a Blob of type `mime` */
export const typedBytes = (data: Blob, mime: string): Blob => (data.type === mime ? data : data.slice(0, data.size, mime));
