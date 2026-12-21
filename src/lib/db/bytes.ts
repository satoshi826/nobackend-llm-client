// Bytes in storage (files' contents and thumbnails, skills' files), kept as a Blob.

/**
 * Bytes as they are stored: copied into memory, never the Blob given or read back. WebKit stores a slice of a file (a
 * zip's entry, as a backup or a skill's zip is read) as the file alone, and once it reads the record back from disk
 * (after the browser restarts) it gives the file's first bytes; and it loses the bytes of a Blob read from IndexedDB
 * and put back into it
 */
export const storedBytes = async (b: Blob): Promise<Blob> => new Blob([await b.arrayBuffer()], { type: b.type });

/** Stored bytes as a Blob of type `mime` */
export const typedBytes = (data: Blob, mime: string): Blob => (data.type === mime ? data : data.slice(0, data.size, mime));
