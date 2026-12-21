// Diagnostics text for bug reports (Settings → 情報 → 診断情報をコピー).
// What it includes: build, browser and its features, storage (by kind, the names of this origin's databases, the copy in
// localStorage and the marker as counts, when the database was made anew and what the browser said it lost, the
// logs of losses found, starts by build and what happened to the database: times, versions and counts), vault
// placement, lock state and how many keys it holds, which providers are on and whether they have a key, model counts,
// settings that are switches or numbers, row counts, recent errors.
// What it never includes: keys (not even the last digits), conversation text, titles, prompts, skills, file
// names, system prompts, URLs of this deployment or of custom endpoints.
import { fieldsOf, finiteOf, messageOf } from '../lib/parse';
import { recentErrors } from '../lib/error-log';
import { tableCounts } from '../lib/db/repo';
import { vaultIsolated } from '../lib/vault/client';
import { keyInfos, vaultState } from './keys';
import { dataLock } from './lock';
import { enabledProviders, models, modelsStates } from './models';
import { settings } from './settings';
import { storedDataInfo } from './mirror';
import { APP_BUILD, newerBuild, shortCommit } from './version';

const yes = (b: unknown) => (b ? 'yes' : 'no');
const mb = (n?: number) => (n == null ? '?' : `${(n / 1024 / 1024).toFixed(1)} MB`);

async function features(): Promise<string[]> {
  // Each may be missing in some browser (or outside a secure context), whatever lib.dom says
  const passkeys = 'PublicKeyCredential' in globalThis;
  let prf = '?';
  try {
    const caps = passkeys && 'getClientCapabilities' in PublicKeyCredential ? await PublicKeyCredential.getClientCapabilities() : undefined;
    prf = caps ? yes(caps['extension:prf']) : passkeys ? 'unknown' : 'no';
  } catch {
    /* not supported */
  }
  return [
    `crypto.subtle: ${yes('crypto' in globalThis && 'subtle' in crypto && crypto.subtle)}`,
    `Trusted Types: ${yes('trustedTypes' in globalThis)}`,
    `BroadcastChannel: ${yes('BroadcastChannel' in globalThis)}`,
    `Service Worker: ${navigator.serviceWorker?.controller ? 'active' : 'serviceWorker' in navigator ? 'not controlling' : 'no'}`,
    `Installed (standalone): ${yes(matchMedia?.('(display-mode: standalone)').matches)}`,
    `Passkey PRF: ${prf}`
  ];
}

export async function diagnosticsText(): Promise<string> {
  const s = settings.value;
  const lines: string[] = ['# nobackend-llm-client diagnostics', `Generated: ${new Date().toISOString()}`, ''];

  lines.push('## Build', `Version: ${APP_BUILD.version}`, `Commit: ${APP_BUILD.commit}`, `Built: ${APP_BUILD.builtAt || '-'}`);
  if (newerBuild.value) lines.push(`Newer build on server: ${newerBuild.value.commit}`);

  lines.push('', '## Browser', `User agent: ${navigator.userAgent}`, `Languages: ${(navigator.languages ?? [navigator.language]).join(', ')}`, `Online: ${yes(navigator.onLine)}`);
  lines.push(...(await features()));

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
  // Every database on this origin, so data left under another name shows
  try {
    const dbs = await indexedDB.databases?.();
    if (dbs) lines.push(`Databases: ${dbs.map((d) => `${d.name ?? '?'} (v${d.version ?? '?'})`).join(', ') || '(none)'}`);
  } catch {
    lines.push('Databases: unavailable');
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
  lines.push(`Copy in localStorage: ${c ? `${c.size} chars, skills ${c.skills}, skill files ${c.files} (left out ${c.left}), settings ${c.settings}${c.sealed ? ', encrypted' : ''}` : 'none'}`);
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
      `- ${when(l.at)}: before ${counts(l.before)}, marker at ${when(l.markerAt)}; last run ${l.lastRun ? `${l.lastRun.version} ${shortCommit(l.lastRun.commit)} at ${when(l.lastRun.at)}` : 'unknown'}; now ${l.build.version} ${shortCommit(l.build.commit)}; made anew ${yes(l.anew)}${lost(l)}`
    );
  lines.push(`Starts (${kept.starts.length}):`);
  for (const st of kept.starts) lines.push(`- ${when(st.at)}: ${st.version} ${shortCommit(st.commit)}${st.controlled ? '' : ', not controlled by the Service Worker'}${st.workerWait === undefined ? '' : `, waited ${st.workerWait} ms for a new Service Worker`}`);
  lines.push(`Database events (${kept.events.length}):`);
  for (const e of kept.events)
    lines.push(
      `- ${when(e.at)}: ${e.kind} by ${e.by} in ${e.where}, build ${e.build ? shortCommit(e.build) : '?'}${e.from !== undefined || e.to !== undefined ? `, v${e.from ?? '?'} → ${e.to === null ? 'none' : `v${e.to ?? '?'}`}` : ''}${lost(e)}`
    );

  const v = vaultState.value;
  lines.push('', '## Vault and encryption', `Vault: ${vaultIsolated ? 'separate origin' : 'same origin'}`, `Passphrase: ${yes(v.hasPassphrase)}`, `Vault locked: ${yes(v.locked)}`, `Keys stored: ${Object.values(keyInfos.value).filter((k) => k?.present).length}`, `Data lock: ${dataLock.value}`);

  lines.push('', '## Providers');
  const enabled = enabledProviders.value;
  if (!enabled.length) lines.push('(none enabled)');
  for (const p of enabled) {
    const k = keyInfos.value[p.id];
    const st = modelsStates.value[p.id];
    const count = models.value.filter((m) => m.providerId === p.id).length;
    lines.push(
      `- ${p.id}: key ${k?.present ? (k.locked ? 'locked' : k.encrypted ? 'encrypted' : 'plain') : 'none'}, models ${count}, list ${st?.fetchedAt ? new Date(st.fetchedAt).toISOString() : 'never'}${st?.error ? `, list error ${st.error.kind}${st.error.status ? ` ${st.error.status}` : ''}` : ''}`
    );
  }

  lines.push(
    '',
    '## Settings',
    `Language: ${s.language}`,
    `Auto lock: ${s.autoLockMinutes} min`,
    `Auto compact: ${yes(s.autoCompact)} (${s.compactThreshold})`,
    `Resend reasoning: ${yes(s.resendReasoning)}`,
    `Temperature: ${s.temperature ?? 'default'}`,
    `Reply suggestions: ${yes(s.replySuggestions)} (${s.suggestionCount})`,
    `Keep answering in the background: ${yes(s.keepAnswering)}`,
    `Tool permissions: ${Object.entries(s.toolPermissions).map(([k, x]) => `${k}=${x}`).join(', ') || 'default'}`,
    `Provider switches: ${JSON.stringify(s.providerSettings)}`
  );

  const errs = recentErrors();
  lines.push('', `## Recent errors (${errs.length}, this page only)`);
  for (const e of errs) lines.push(`- ${new Date(e.at).toISOString()} [${e.source}${e.provider ? `/${e.provider}` : ''}${e.kind ? ` ${e.kind}` : ''}${e.status ? ` ${e.status}` : ''}] ${e.message}`);
  if (!errs.length) lines.push('(none)');
  return lines.join('\n');
}
