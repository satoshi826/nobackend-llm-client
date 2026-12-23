// Server-Sent Events parser (for fetch's ReadableStream)
// - handles events and UTF-8 characters split across chunk boundaries
// - ignores comment lines (": keep-alive") and every field but event and data
// - joins multi-line data with "\n"
import { fieldsOf } from '../parse';

/** Each event with data: its data, and its name ('' for one without) */
export async function* parseSSE(stream: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<{ event: string; data: string }> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let event = '';
  let dataLines: string[] = [];
  const take = (line: string) => {
    const data = valueOf('data', line);
    if (data !== undefined) dataLines.push(data);
    event = valueOf('event', line) ?? event;
  };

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
          if (dataLines.length > 0) yield { event, data: dataLines.join('\n') };
          dataLines = [];
          event = '';
          continue;
        }
        take(line);
      }
    }
    buffer += decoder.decode();
    // Emit the remaining data even without a trailing blank line
    for (const line of buffer.split(/\r?\n/)) take(line);
    if (dataLines.length > 0) yield { event, data: dataLines.join('\n') };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
}

/**
 * The JSON of each event's data (data that is not JSON skipped), up to "[DONE]". An event named error is one whatever
 * its data holds (LM Studio sends a bare string): data that is no error body of an API's own goes as { type: 'error',
 * error }, which every adapter reads as an error. A stream the signal stopped throws its reason, as reading a stopped
 * fetch does
 */
export async function* parseSSEJson(stream: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<unknown> {
  for await (const { event, data } of parseSSE(stream, signal)) {
    if (data.trim() === '[DONE]') break;
    const failed = event === 'error';
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      if (!failed) continue;
      json = data;
    }
    const { type, error } = fieldsOf(json);
    yield failed && type !== 'error' && !error ? { type: 'error', error: json } : json;
  }
  signal.throwIfAborted();
}

/** A field's value (its one leading space dropped); undefined for a line of any other field or a comment */
const valueOf = (field: string, line: string): string | undefined => (line === field ? '' : line.startsWith(`${field}:`) ? line.slice(field.length + 1).replace(/^ /, '') : undefined);

function indexOfNewline(s: string): number {
  const n = s.indexOf('\n');
  const r = s.indexOf('\r');
  if (n < 0) return r < 0 ? -1 : r === s.length - 1 ? -1 : r; // a trailing \r waits for \n
  if (r < 0) return n;
  return Math.min(n, r);
}
