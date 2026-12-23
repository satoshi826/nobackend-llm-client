// Diagnostics text for bug reports (Settings → 情報 → 診断情報をコピー).
// What it includes: build, browser and its features, storage (by kind, where the database is and whether that place says
// it is persisted, the names of this origin's databases, the copy in
// localStorage and the marker as counts, which marks left in each kind of storage were gone at a start, the browser's
// version and the site's use and quota at each start, when the database was made anew and what the browser said it lost, the
// logs of losses found, starts by build and what happened to the database: times, versions and counts), vault
// placement, lock state, how many keys it holds and when it last restored them from its copy, which providers are on and whether they have a key, model counts,
// settings that are switches or numbers, row counts, recent errors.
// What it never includes: keys (not even the last digits), conversation text, titles, prompts, skills, file
// names, system prompts, URLs of this deployment or of custom endpoints.
import { fieldsOf, finiteOf, messageOf } from '../lib/parse';
import { recentErrors } from '../lib/error-log';
import { tableCounts } from '../lib/db/repo';
import { vaultIsolated } from '../lib/vault/client';
import { keyInfos } from './keys';
import { enabledProviders, models, modelsStates } from './models';
import { settings } from './settings';
import { storedDataInfo } from './mirror';
import { copiedConversations } from '../lib/db/conversation-copy';
import { keysPlace, keysRestored } from './keys';
import { databaseName } from '../lib/db/schema';
import { placeInfo, storageOf } from '../lib/db/place';
import { APP_BUILD, newerBuild, shortCommit } from './version';

const yes = (b: unknown) => (b ? 'yes' : 'no');
const mb = (n?: number) => (n == null ? '?' : `${(n / 1024 / 1024).toFixed(1)} MB`);

function features(): string[] {
  // Each may be missing in some browser (or outside a secure context), whatever lib.dom says
  return [
    `crypto.subtle: ${yes('crypto' in globalThis && 'subtle' in crypto && crypto.subtle)}`,
    `Trusted Types: ${yes('trustedTypes' in globalThis)}`,
    `BroadcastChannel: ${yes('BroadcastChannel' in globalThis)}`,
    `Service Worker: ${navigator.serviceWorker?.controller ? 'active' : 'serviceWorker' in navigator ? 'not controlling' : 'no'}`,
    `Installed (standalone): ${yes(matchMedia?.('(display-mode: standalone)').matches)}`
  ];
}

export async function diagnosticsText(): Promise<string> {
  const s = settings.value;
  const lines: string[] = ['# nobackend-llm-client diagnostics', `Generated: ${new Date().toISOString()}`, ''];

  lines.push('## Build', `Version: ${APP_BUILD.version}`, `Commit: ${APP_BUILD.commit}`, `Built: ${APP_BUILD.builtAt || '-'}`);
  if (newerBuild.value) lines.push(`Newer build on server: ${newerBuild.value.commit}`);

  lines.push('', '## Browser', `User agent: ${navigator.userAgent}`, `Languages: ${(navigator.languages ?? [navigator.language]).join(', ')}`, `Online: ${yes(navigator.onLine)}`);
  lines.push(...features());

  lines.push('', '## Storage');
  try {
    const est = await navigator.storage?.estimate?.();
    const persisted = await navigator.storage?.persisted?.();
    lines.push(`Used / quota: ${mb(est?.usage)} / ${mb(est?.quota)}`, `Persistent: ${yes(persisted)}`, `Asked to keep: ${s.keepDataAskedAt ? new Date(s.keepDataAskedAt).toISOString() : 'never'}`);
    // Chrome splits the use by kind: tells data still in IndexedDB from the app's own cached files
    const details = est && 'usageDetails' in est ? fieldsOf(est.usageDetails) : undefined;
    if (details) lines.push(`Used by kind: ${Object.entries(details).map(([k, n]) => `${k} ${mb(finiteOf(n))}`).join(', ') || '(none)'}`);
  } catch {
    lines.push('Estimate: unavailable');
  }
  // Where the database is, and every database on this origin, so data left under another name shows
  const named = (dbs: IDBDatabaseInfo[]) => dbs.map((d) => `${d.name ?? '?'} (v${d.version ?? '?'})`).join(', ') || '(none)';
  try {
    const { bucket, old } = await placeInfo(databaseName());
    const used = storageOf(databaseName()) === indexedDB ? 'default storage' : 'storage bucket';
    lines.push(`Database in: ${used}${'storageBuckets' in navigator ? '' : ' (this browser has no storage buckets)'}`);
    lines.push(`Its bucket: ${bucket ? `persisted ${yes(bucket.persisted)}, databases ${named(bucket.databases)}` : 'none'}`);
    lines.push(`Its place in the default storage: ${old}`);
    const dbs = await indexedDB.databases?.();
    if (dbs) lines.push(`Databases in the default storage: ${named(dbs)}`);
  } catch (e) {
    lines.push(`Databases: unavailable (${messageOf(e).slice(0, 120)})`);
  }
  try {
    const counts = await tableCounts();
    lines.push(`Rows: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  } catch (e) {
    lines.push(`Rows: unavailable (${messageOf(e).slice(0, 120)})`);
  }
  // The copy kept apart from the database, and what tells whether the browser emptied it (state/mirror.ts)
  const kept = storedDataInfo();
  const when = (at: number) => new Date(at).toISOString();
  const c = kept.copy;
  lines.push(`Copy in localStorage: ${c ? `${c.size} chars, skills ${c.skills}, skill files ${c.files} (left out ${c.left}), settings ${c.settings}` : 'none'}`);
  const copied = copiedConversations();
  lines.push(`Conversations copied to localStorage: ${copied.ids.length}, ${copied.size} chars`);
  const m = kept.marker;
  lines.push(`Marker: ${m ? `conversations ${m.conversations}, messages ${m.messages}, skills ${m.skills}, files ${m.files}, at ${when(m.at)}` : 'none'}`);
  const made = kept.created;
  lines.push(`Database made anew: ${made ? `${when(made.at)}${made.dataLoss ? ` (data loss: ${made.dataLoss}${made.message ? `, ${made.message}` : ''})` : ''}` : 'not seen'}`);
  lines.push(`Deleted while open: ${kept.cleared ? when(kept.cleared.at) : 'not seen'}`);
  if (kept.loss) lines.push(`Found emptied: ${when(kept.loss.at)}, ${kept.loss.restored ? 'copy restored' : 'copy not restored'}`);
  const counts = (c: { conversations: number; messages: number; skills: number; files: number }) => `conversations ${c.conversations}, messages ${c.messages}, skills ${c.skills}, files ${c.files}`;
  const lost = (x: { dataLoss?: string; message?: string }) => (x.dataLoss ? `, data loss ${x.dataLoss}${x.message ? ` (${x.message})` : ''}` : '');
  lines.push(`Losses found (${kept.losses.length}):`);
  for (const l of kept.losses)
    lines.push(
      `- ${when(l.at)}: before ${counts(l.before)}, marker at ${when(l.markerAt)}; last run ${l.lastRun ? `${l.lastRun.version} ${shortCommit(l.lastRun.commit)} at ${when(l.lastRun.at)} on ${l.lastRun.browser || '?'}${l.lastRun.quota === undefined ? '' : `, used ${mb(l.lastRun.usage)} of ${mb(l.lastRun.quota)}`}` : 'unknown'}; now ${l.build.version} ${shortCommit(l.build.commit)} on ${l.browser || '?'}; storage gone: ${l.gone.join(', ') || 'none'}, kept: ${l.kept.join(', ') || 'none'}; made anew ${yes(l.anew)}${lost(l)}`
    );
  lines.push(`Starts (${kept.starts.length}):`);
  for (const st of kept.starts) lines.push(`- ${when(st.at)}: ${st.version} ${shortCommit(st.commit)}${st.controlled ? '' : ', not controlled by the Service Worker'}${st.workerWait === undefined ? '' : `, waited ${st.workerWait} ms for a new Service Worker`}${st.opened && `, ${st.opened}`}${st.notKept ? ', data not kept by the browser' : ''}${st.quota === undefined ? '' : `, used ${mb(st.usage)} of ${mb(st.quota)}`}${st.bucketPersisted === undefined ? '' : `, in a bucket ${st.bucketPersisted ? 'persisted' : 'NOT persisted'}`}${st.gone.length ? `, storage gone: ${st.gone.join(', ')}` : ''}${st.browser && `, ${st.browser}`}`);
  lines.push(`Database events (${kept.events.length}):`);
  for (const e of kept.events)
    lines.push(
      `- ${when(e.at)}: ${e.kind} by ${e.by} in ${e.where}, build ${e.build ? shortCommit(e.build) : '?'}${e.from !== undefined || e.to !== undefined ? `, v${e.from ?? '?'} → ${e.to === null ? 'none' : `v${e.to ?? '?'}`}` : ''}${lost(e)}`
    );

  const keys = Object.values(keyInfos.value);
  lines.push(
    '',
    '## Vault',
    `Vault: ${vaultIsolated ? 'separate origin' : 'same origin'}`,
    `Keys in: ${keysPlace.value ? `${keysPlace.value.bucket ? 'storage bucket' : 'default storage'}, persisted ${yes(keysPlace.value.persisted)}` : 'unknown'}`,
    `Keys stored: ${keys.filter((k) => k?.present).length}`,
    `Keys restored from the vault's localStorage copy: ${keysRestored.value ? `${keysRestored.value.keys} at ${when(keysRestored.value.at)}` : 'never'}`
  );

  lines.push('', '## Providers');
  const enabled = enabledProviders.value;
  if (!enabled.length) lines.push('(none enabled)');
  for (const p of enabled) {
    const k = keyInfos.value[p.id];
    const st = modelsStates.value[p.id];
    const count = models.value.filter((m) => m.providerId === p.id).length;
    lines.push(
      `- ${p.id}: key ${k?.present ? 'set' : 'none'}, models ${count}, list ${st?.fetchedAt ? new Date(st.fetchedAt).toISOString() : 'never'}${st?.error ? `, list error ${st.error.kind}${st.error.status ? ` ${st.error.status}` : ''}` : ''}`
    );
  }

  lines.push(
    '',
    '## Settings',
    `Language: ${s.language}`,
    `Auto compact: ${yes(s.autoCompact)} (${s.compactThreshold})`,
    `Resend reasoning: ${yes(s.resendReasoning)}`,
    `Temperature: ${s.temperature ?? 'default'}`,
    `Reply suggestions: ${yes(s.replySuggestions)} (${s.suggestionCount})`,
    `Keep answering in the background: ${yes(s.keepAnswering)}`,
    `Go on after tasks: ${yes(s.goOnAfterTasks)}`,
    `Tool permissions: ${Object.entries(s.toolPermissions).map(([k, x]) => `${k}=${x}`).join(', ') || 'default'}`,
    `Provider switches: ${JSON.stringify(s.providerSettings)}`
  );

  const errs = recentErrors();
  lines.push('', `## Recent errors (${errs.length}, this page only)`);
  for (const e of errs) lines.push(`- ${new Date(e.at).toISOString()} [${e.source}${e.provider ? `/${e.provider}` : ''}${e.kind ? ` ${e.kind}` : ''}${e.status ? ` ${e.status}` : ''}] ${e.message}`);
  if (!errs.length) lines.push('(none)');
  return lines.join('\n');
}
