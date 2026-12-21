// Messaging between the key vault and the app (MessagePort). Validates send requests, has the key store attach the key and send, and streams the response back.
import { PASSTHROUGH_HEADERS, type FromVault, type ToVault } from '../src/lib/vault/protocol';
import { allStatus, allowedHosts, clearAll, KeyError, keyedFetch, refusal } from './store';
import { t } from './messages';

export { allowedHosts };

const inflight = new Map<string, AbortController>();

export async function handle(msg: ToVault, send: (m: FromVault, transfer?: Transferable[]) => void) {
  if (msg.type === 'status') {
    send({ type: 'status', providers: await allStatus() });
    return;
  }
  if (msg.type === 'clear-all') {
    await clearAll();
    send({ type: 'ack', id: msg.id });
    return;
  }
  if (msg.type === 'abort') {
    inflight.get(msg.id)?.abort();
    return;
  }
  const err = refusal(msg.providerId, msg.url);
  if (err) return send({ type: 'error', id: msg.id, kind: 'host-mismatch', message: err });
  const ctrl = new AbortController();
  inflight.set(msg.id, ctrl);
  try {
    const res = await keyedFetch(msg.providerId, msg.url, { method: msg.method, headers: msg.headers, body: msg.body, signal: ctrl.signal });
    const outHeaders: [string, string][] = [];
    for (const h of PASSTHROUGH_HEADERS) {
      const v = res.headers.get(h);
      if (v !== null) outHeaders.push([h, v]);
    }
    send({ type: 'head', id: msg.id, status: res.status, statusText: res.statusText, headers: outHeaders });
    if (res.body) {
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        send({ type: 'chunk', id: msg.id, chunk: value }, [value.buffer]);
      }
    }
    send({ type: 'end', id: msg.id });
  } catch (e) {
    if (e instanceof KeyError) send({ type: 'error', id: msg.id, kind: e.kind, message: e.message });
    else {
      const aborted = e instanceof Error && e.name === 'AbortError';
      send({ type: 'error', id: msg.id, kind: aborted ? 'aborted' : 'network-or-cors', message: aborted ? t('common.stopped') : t('common.connectFailed') });
    }
  } finally {
    inflight.delete(msg.id);
  }
}
