// Files' versions in the browser's database (lib/vfs/versions.ts): a row per version (versions), and each content a
// version names once, by its key (versionData), from when it stops being a file's current content, and so each picture
// of a version's view. A key is an HMAC-SHA256 of the content under a random secret of this database (a setting,
// encrypted with a passphrase as the user's text is), so a key tells nothing of what it is of to one without the data
// key, and stays the same when the passphrase is set or removed. Contents are encrypted as files' contents are
// (bytes.ts).
import { approxBytes, db, type StoredRow } from './schema';
import { currentDataKey, openValue, seal, sealValue, unseal } from './sealed';
import { isStoredAs, openStored, storedBytes } from './bytes';
import { fromBase64, toBase64 } from '../base64';
import { keyBytes, keyText } from '../vfs/version-rules';
import type { DataKey } from '../crypto/data';
import type { Content } from '../vfs/store';
import type { VersionStore } from '../vfs/versions';

/** The setting that holds the secret keys are made with; not in backups (it starts with secret) */
const SECRET_SETTING = 'secret:versionKey';
const rowId = (v: { fileId: string; at: number }) => `${v.fileId}:${v.at}`;

let secret: { of: object; key: Promise<CryptoKey> } | null = null;
/** The HMAC key of this database's secret, made the first time a key is needed */
function hmacKey(): Promise<CryptoKey> {
  const d = db();
  if (secret?.of !== d)
    secret = {
      of: d,
      key: (async () => {
        const stored = await d.settings.get(SECRET_SETTING);
        const had = stored ? await openValue(stored) : undefined;
        const raw = typeof had === 'string' ? had : toBase64(crypto.getRandomValues(new Uint8Array(32)));
        if (raw !== had) await d.settings.put({ key: SECRET_SETTING, ...(await sealValue(raw)) });
        return crypto.subtle.importKey('raw', fromBase64(raw), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      })()
    };
  const made = secret;
  made.key.catch(() => {
    if (secret === made) secret = null;
  });
  return made.key;
}

const opened = (rows: StoredRow<'versions'>[]) => Promise.all(rows.map((r) => unseal(r)));

async function dataRow(key: string, content: Content, dataKey: DataKey | null): Promise<StoredRow<'versionData'>> {
  return typeof content === 'string' ? seal('versionData', { id: key, text: content }, dataKey) : { id: key, data: await storedBytes(content, dataKey) };
}

export const dbVersions: VersionStore = {
  list: async (fileId) => opened(await db().versions.where('fileId').equals(fileId).toArray()),
  key: async (content) => keyText(await crypto.subtle.sign('HMAC', await hmacKey(), await keyBytes(content))),
  has: async (key) => (await db().versionData.where('id').equals(key).count()) > 0,
  async read(key, mime) {
    const row = await db().versionData.get(key);
    if (!row) return undefined;
    if ('data' in row) return openStored(row.data, mime, currentDataKey());
    const r = await unseal(row);
    return 'text' in r ? r.text : '';
  },
  async commit(c) {
    // Encrypted first: a transaction ends as soon as it waits on anything but the database
    const dataKey = currentDataKey();
    const rows = await Promise.all(c.put.map((v) => seal('versions', { id: rowId(v), ...v }, dataKey)));
    const data = await Promise.all(c.contents.map(([key, content]) => dataRow(key, content, dataKey)));
    await db().transaction('rw', db().versions, db().versionData, async () => {
      if (data.length) await db().versionData.bulkPut(data);
      await db().versions.bulkDelete(c.remove.map(rowId));
      if (rows.length) await db().versions.bulkPut(rows);
      await dropUnnamed(c.remove);
    });
  },
  async drop(fileIds) {
    await db().transaction('rw', db().versions, db().versionData, async () => {
      const rows = await db().versions.where('fileId').anyOf(fileIds).toArray();
      await db().versions.bulkDelete(rows.map((r) => r.id));
      await dropUnnamed(rows);
    });
  }
};

/** Remove the contents and pictures of these rows that no version names any more (in a transaction on both tables) */
async function dropUnnamed(rows: { key: string; thumb?: string }[]): Promise<void> {
  const v = db().versions;
  for (const key of new Set(rows.flatMap((r) => [r.key, r.thumb ?? '']))) {
    if (key && (await v.where('key').equals(key).count()) + (await v.where('thumb').equals(key).count()) === 0) await db().versionData.delete(key);
  }
}

/** Every version of these files goes, with the contents no other version names (a file purged from the trash) */
export const dropVersions = (fileIds: string[]) => dbVersions.drop(fileIds);

/**
 * Encrypt (to: a key) or decrypt (to: null) the versions, their contents and the secret their keys are made with.
 * What is already in the form asked for stays as it is (a run stopped halfway)
 */
export async function resealVersions(from: DataKey | null, to: DataKey | null): Promise<void> {
  const d = db();
  // Encrypting turns plain rows sealed, decrypting sealed rows plain: a row already turned is left
  const turned = (r: { enc?: unknown }) => (to ? from === null && r.enc !== undefined : r.enc === undefined);
  for (const raw of await d.versions.toArray()) if (!turned(raw)) await d.versions.put(await seal('versions', await unseal(raw, from), to));
  for (const id of await d.versionData.toCollection().primaryKeys()) {
    const r = await d.versionData.get(id);
    if (!r) continue;
    if ('data' in r) {
      if (!isStoredAs(r.data, from, to)) await d.versionData.put({ ...r, data: await storedBytes(await openStored(r.data, '', from), to) });
    } else if (!turned(r)) await d.versionData.put(await seal('versionData', await unseal(r, from), to));
  }
  const s = await d.settings.get(SECRET_SETTING);
  if (s) await d.settings.put({ key: SECRET_SETTING, ...(await sealValue(await openValue(s, from), to)) });
}

/** The rough stored size of the contents kept for versions, read one at a time */
export async function versionBytes(): Promise<number> {
  let bytes = 0;
  await db().versionData.each((r) => void (bytes += approxBytes(r)));
  return bytes;
}
