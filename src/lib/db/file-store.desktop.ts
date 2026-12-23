// The file store of the desktop app (desktop/): the files are one folder on disk, the Files folder, which the shell
// reaches for the app page through its endpoints (desktop/src-tauri/src/files.rs); the store over it is
// folder-store.ts. Removed files go to the Trash.
import { TranslatedError } from '../i18n';
import { t } from './messages';
import { folderStore, StaleWrite, type Disk, type Listed } from './folder-store';
import type { FolderChoice } from './file-store';
import { isRecord } from '../parse';

async function call(endpoint: string, params: Record<string, string>, init: RequestInit = {}): Promise<Response> {
  return fetch(`/__files/${endpoint}?${new URLSearchParams(params)}`, { ...init, headers: { 'X-NBL-Native': '1', ...init.headers } });
}

function refusal(r: Response, path: string): Error {
  if (r.status === 412) return new StaleWrite(path);
  if (r.status === 400) return new TranslatedError(() => t('files.badName', { path }));
  if (r.status === 423) return new TranslatedError(() => t('files.readOnly', { path }));
  return new Error(`${path} could not be saved in the Files folder (${r.status})`);
}

/** The shell's listing of the Files folder: where it is, and its files (an entry not well-formed is left out) */
function parseListing(raw: unknown): { root: string; at: number; files: Listed[] } | undefined {
  if (!isRecord(raw) || typeof raw.root !== 'string' || typeof raw.at !== 'number' || !Array.isArray(raw.files)) return undefined;
  const files = raw.files.flatMap((f: unknown): Listed[] =>
    isRecord(f) && typeof f.path === 'string' && typeof f.size === 'number' && typeof f.mtime === 'number' && typeof f.version === 'string'
      ? [{ path: f.path, size: f.size, mtime: f.mtime, version: f.version }]
      : []
  );
  return { root: raw.root, at: raw.at, files };
}

/** A response's version of a file (its ETag), which the shell always sends */
function versionOf(r: Response, path: string): string {
  const v = r.headers.get('ETag');
  if (v === null) throw new Error(`${path}: the Files folder gave no version`);
  return v;
}

/** Where the Files folder is, as the last listing said */
let root = '';

const shellDisk: Disk = {
  async list() {
    const r = await call('list', {});
    if (!r.ok) throw new Error(`The Files folder could not be read (${r.status})`);
    const listing = parseListing(await r.json());
    if (!listing) throw new Error('The Files folder could not be read (not a listing)');
    root = listing.root;
    return listing;
  },
  async location() {
    if (!root) await shellDisk.list();
    return root;
  },
  async read(path, limit) {
    const r = await call('read', limit === undefined ? { path } : { path, limit: String(limit) });
    if (r.status === 413) throw new TranslatedError(() => t('files.tooLarge', { path }));
    if (r.status === 400) throw refusal(r, path);
    if (!r.ok) return undefined;
    return { data: await r.blob(), version: versionOf(r, path), readOnly: r.headers.has('X-NBL-Read-Only') };
  },
  async write(path, data, over) {
    const r = await call('write', { path }, { method: 'PUT', body: data, headers: over ? { 'If-Match': over } : { 'If-None-Match': '*' } });
    if (!r.ok) throw refusal(r, path);
    return versionOf(r, path);
  },
  async move(from, to) {
    const r = await call('move', { from, to }, { method: 'POST' });
    if (!r.ok) throw refusal(r, to);
  },
  async remove(paths) {
    const r = await call('trash', {}, { method: 'POST', body: JSON.stringify(paths) });
    if (!r.ok) throw new Error(`The files could not be moved to the Trash (${r.status})`);
  },
  // A long poll: the shell answers once a change has settled, or after a while with none
  async changed(after, signal) {
    const r = await call('changes', { after: String(after) }, { signal });
    if (!r.ok) throw new Error(`changes: ${r.status}`);
    const body: unknown = await r.json();
    if (!isRecord(body) || typeof body.at !== 'number') throw new Error('changes: not a count');
    return body.at;
  },
  async reveal(path) {
    const r = await call('reveal', path ? { path } : {}, { method: 'POST' });
    if (!r.ok) throw new Error(`The Finder could not show ${path ?? 'the Files folder'} (${r.status})`);
  }
};

export const fileStore = folderStore(shellDisk);

/** The files are always the Files folder: nothing to choose */
export const folderChoice: FolderChoice | null = null;
