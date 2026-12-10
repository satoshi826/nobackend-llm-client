// Server-Sent Events parser (for fetch's ReadableStream)
// - handles events and UTF-8 characters split across chunk boundaries
// - ignores comment lines (": keep-alive") and every field but data
// - joins multi-line data with "\n"

/** Each event's data */
export async function* parseSSE(stream: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let dataLines: string[] = [];

  const onAbort = () => {
    reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = indexOfNewline(buffer)) >= 0) {
        const line = buffer.slice(0, nl);
        const skip = buffer[nl] === '\r' && buffer[nl + 1] === '\n' ? 2 : 1;
        buffer = buffer.slice(nl + skip);
        if (line === '') {
          if (dataLines.length > 0) yield dataLines.join('\n');
          dataLines = [];
          continue;
        }
        const data = dataOf(line);
        if (data !== undefined) dataLines.push(data);
      }
    }
    buffer += decoder.decode();
    // Emit the remaining data even without a trailing blank line
    for (const line of buffer.split(/\r?\n/)) {
      const data = dataOf(line);
      if (data !== undefined) dataLines.push(data);
    }
    if (dataLines.length > 0) yield dataLines.join('\n');
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
}

/**
 * The JSON of each event's data (data that is not JSON skipped), up to "[DONE]". A stream the signal stopped throws its
 * reason, as reading a stopped fetch does
 */
export async function* parseSSEJson(stream: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<unknown> {
  for await (const data of parseSSE(stream, signal)) {
    if (data.trim() === '[DONE]') break;
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      continue;
    }
    yield json;
  }
  signal.throwIfAborted();
}

/** A data field's value (its one leading space dropped); undefined for a line of any other field or a comment */
const dataOf = (line: string): string | undefined => (line === 'data' ? '' : line.startsWith('data:') ? line.slice(5).replace(/^ /, '') : undefined);

function indexOfNewline(s: string): number {
  const n = s.indexOf('\n');
  const r = s.indexOf('\r');
  if (n < 0) return r < 0 ? -1 : r === s.length - 1 ? -1 : r; // a trailing \r waits for \n
  if (r < 0) return n;
  return Math.min(n, r);
}
