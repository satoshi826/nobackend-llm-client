// The folder the CLI was started in, as the page reaches it: the desktop shell's file endpoints
// (desktop/src-tauri/src/files.rs) for one folder, which the app sees as a folder of its Files tab named like it. Paths
// stay in it, links are not followed, a content that changed since it was read is not written over, and a deleted file
// goes to the CLI's trash.
import { randomUUID } from 'node:crypto';
import { constants, watch, type FSWatcher, type Stats } from 'node:fs';
import { access, chmod, copyFile, link, lstat, mkdir, open, readdir, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { stringsOf } from '../src/lib/parse.ts';
import { nameProblem, pathKey, portableName } from '../src/lib/vfs/names.ts';

export interface Request {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: Buffer;
}
export interface Answer {
  status: number;
  headers?: Record<string, string>;
  body?: Buffer | string;
}

/** What the app holds of a path (src/lib/paths.ts): deeper or longer ones are not shown to it */
const MAX_FOLDERS = 7;
const MAX_PATH = 200;
/** The largest file read whole (paths.ts MAX_FILE_BYTES) */
const MAX_READ = 30 * 1024 * 1024;
/** The most files a folder may show: the app reads the start of each at the first start in it */
export const MAX_FILES = 10_000;
const TEMP = '.nbl-';
/** A poll for changes answers after this long with none; else once they have settled, or gone on for the longest wait */
const POLL_MS = 25_000;
const SETTLE_MS = 150;
const SETTLE_MAX_MS = 1000;

/**
 * A name as the rules below take it: a disk may take for one name what the app takes for two (macOS: ſ and s, ß and ss, a
 * character that shows nothing and none), so a rule by the app's form alone could be passed by
 */
const ruleKey = (name: string) => name.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').toUpperCase().toLowerCase();

/** The system's files, this one's temporary ones, and git's own (in a worktree .git is a file, which says where the rest and its hooks are): neither shown nor written, and nothing said of them */
const SYSTEM = /^(\.ds_store|\.localized|icon\r|\._.*|\.nbl-.*|\.git)$/;
const isSystem = (name: string) => SYSTEM.test(ruleKey(name));
/** What an editor or a user adds to the name of a file's copy */
const COPY = /(~|\.(bak|backup|old|orig|save|copy|tmp|sw[a-p]))+$/;
/** Files that usually hold passwords, keys or tokens: neither shown to the model nor written, nor are copies of them */
const SECRET =
  /^(\.env([._-].*)?|\.envrc|.+\.(pem|key|p8|p12|pfx|ppk|jks|keystore|kdbx|tfstate|tfvars(\.json)?)|id_(rsa|dsa|ecdsa|ed25519)([._-].*)?|\.(npmrc|netrc|pypirc|pgpass|my\.cnf|git-credentials|htpasswd|dockercfg|vault-token|s3cfg)|_netrc|\.yarnrc\.yml|credentials(\.(json|ya?ml|toml|ini))?|(client_secret|service[-_]account).*\.json|\..+_history)$/;
/** An .env meant to be copied, and the public half of a key: shown */
const NO_SECRET = /^\.env([._-].*)?[._-](example|sample|template|dist)$|^\.env[._-](example|sample|template|dist)([._-].*)?$|^id_.*\.pub$/;
export function isSecret(name: string): boolean {
  // An editor's own file of .env is ..env.swp
  const key = ruleKey(name).replace(COPY, '').replace(/^\.\./, '.');
  return SECRET.test(key) && !NO_SECRET.test(key);
}
/** A folder of tools, or of installed packages */
const isToolFolder = (name: string) => /^(\..*|node_modules)$/.test(ruleKey(name));

/** An endpoint's refusal, by its status */
class Refused extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Refused (${status})`);
    this.status = status;
  }
}
/** More files than the app takes */
export class TooManyFiles extends Error {}

const codeOf = (e: unknown): unknown => (e instanceof Error && 'code' in e ? e.code : undefined);
const missing = (e: unknown): undefined => {
  if (codeOf(e) !== 'ENOENT') throw e;
  return undefined;
};

const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
/** Changes with any write to the file: a new inode, time or size */
const versionOf = (s: Stats) => `${s.ino}-${s.mtimeMs}-${s.size}`;

/** Whether its owner lets it be read only */
const isReadOnly = (path: string) =>
  access(path, constants.W_OK).then(
    () => false,
    () => true
  );

const isSame = (a: Stats, b: Stats) => a.ino === b.ino && a.dev === b.dev;

/** Renames a file to a path nothing is at, else refused (412), even for what came since the last look */
async function renameToFree(from: string, to: string): Promise<void> {
  try {
    await link(from, to);
    await unlink(from);
  } catch (e) {
    if (codeOf(e) === 'EEXIST') throw new Refused(412);
    // A disk with no links (exFAT) checks just before
    if (codeOf(e) !== 'ENOTSUP' && codeOf(e) !== 'EPERM') throw e;
    if (await lstat(to).catch(missing)) throw new Refused(412);
    await rename(from, to);
  }
}

/** A folder's name in the app: the folder's own, where every disk takes it (src/lib/vfs/names.ts) */
export function shownName(dir: string): string {
  const name = basename(dir)
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N} ._()-]/gu, '-')
    .replace(/^\.+/, '')
    .trim();
  // Not cut in the middle of a character
  return name ? portableName(name.slice(0, 60).replace(/[\ud800-\udbff]$/, '')) : 'folder';
}

interface Listed {
  path: string;
  size: number;
  mtime: number;
  version: string;
}

export class Folder {
  /** Its real path */
  readonly root: string;
  /** Its name in the app, which every path given begins with */
  readonly name: string;
  private readonly trash: string;
  /** Changes seen since the start, and who waits for the next */
  private changes = 0;
  private waiting = new Set<() => void>();
  private watcher: FSWatcher | undefined;
  /** Files put in the trash since the last look at it */
  private trashed = 0;

  /** root: a real path (realpath); trash: a folder outside it, where deleted files go */
  constructor(root: string, trash: string) {
    this.root = root;
    this.name = shownName(root);
    this.trash = trash;
  }

  static async at(dir: string, trash: string): Promise<Folder> {
    return new Folder(await realpath(dir), trash);
  }

  close() {
    this.watcher?.close();
  }

  /** Every file the app sees, and the paths left out for the user to know of (secrets; too deep, too long, or with a name the app does not take) */
  async list(): Promise<{ files: Listed[]; secrets: string[]; unfit: string[] }> {
    const files: Listed[] = [];
    const secrets: string[] = [];
    const unfit: string[] = [];
    const walk = async (dir: string, prefix: string, depth: number): Promise<void> => {
      // In byte order: of names the app takes for one, the first
      const names = (await readdir(dir).catch(() => [])).toSorted(byBytes);
      const seen = new Set<string>();
      for (const n of names) {
        if (isSystem(n) || seen.has(pathKey(n))) continue;
        seen.add(pathKey(n));
        const s = await lstat(join(dir, n)).catch(() => undefined);
        const path = prefix + n.normalize('NFC');
        // A name the app would not take
        const odd = nameProblem(n) !== null;
        if (s?.isDirectory()) {
          if (isToolFolder(n)) continue;
          if (depth < MAX_FOLDERS && !odd) await walk(join(dir, n), `${path}/`, depth + 1);
          else unfit.push(`${path}/`);
        } else if (s?.isFile()) {
          const shown = `${this.name}/${path}`;
          if (isSecret(n)) secrets.push(path);
          else if (odd || shown.length > MAX_PATH) unfit.push(path);
          else if (files.push({ path: shown, size: s.size, mtime: Math.floor(s.mtimeMs), version: versionOf(s) }) > MAX_FILES) throw new TooManyFiles();
        }
      }
    };
    await walk(this.root, '', 1);
    return { files, secrets, unfit };
  }

  /** The endpoints (file-store.desktop.ts calls them) */
  async answer(r: Request): Promise<Answer> {
    const query = (name: string) => {
      const v = r.url.searchParams.get(name);
      if (v === null) throw new Refused(400);
      return v;
    };
    try {
      switch (`${r.method} ${r.url.pathname}`) {
        case 'GET /__files/list': {
          this.watch();
          // Counted before the listing: a change made while it is read is told after it
          const at = this.changes;
          return json({ root: this.root, at, files: (await this.list()).files });
        }
        case 'GET /__files/changes':
          return json({ at: await this.changedAfter(Number(query('after'))) });
        case 'GET /__files/read': {
          const limit = r.url.searchParams.get('limit');
          return await this.read(query('path'), limit === null ? undefined : Number(limit));
        }
        case 'PUT /__files/write':
          return { status: 200, headers: { ETag: await this.write(query('path'), r.body, r.headers) } };
        case 'POST /__files/move':
          await this.move(query('from'), query('to'));
          return { status: 200 };
        case 'POST /__files/trash':
          await this.remove(stringsOf(JSON.parse(r.body.toString('utf8'))));
          return { status: 200 };
        default:
          return { status: 404 };
      }
    } catch (e) {
      if (e instanceof Refused) return { status: e.status };
      return { status: e instanceof TooManyFiles ? 413 : 500 };
    }
  }

  // ---- Paths ----

  /** A path's names under the folder; refused for one outside it, and for one the listing leaves out */
  private names(path: string): string[] {
    const folder = path.endsWith('/');
    const [top, ...names] = (folder ? path.slice(0, -1) : path).split('/');
    if (top === undefined || pathKey(top) !== pathKey(this.name) || !names.length) throw new Refused(400);
    names.forEach((n, i) => {
      const isFolder = folder || i < names.length - 1;
      if (['', '.', '..'].includes(n) || /[\0/\\]/.test(n) || isSystem(n) || (isFolder ? isToolFolder(n) : isSecret(n))) throw new Refused(400);
    });
    return names;
  }

  /**
   * Where a path is: its folder, its last name as the disk has it, and what is there. Its folders are made when `make`;
   * else a missing one is refused (404). A link is refused wherever it leads: it could lead out of the folder
   */
  private async place(names: string[], make = false): Promise<{ dir: string; name: string; path: string; found?: Stats }> {
    let dir = this.root;
    const find = async (name: string) => (await readdir(dir)).filter((n) => !isSystem(n) && pathKey(n) === pathKey(name)).toSorted(byBytes)[0];
    const there = async (path: string) => {
      const s = await lstat(path);
      if (s.isSymbolicLink()) throw new Refused(403);
      return s;
    };
    for (const name of names.slice(0, -1)) {
      const on = await find(name);
      if (on === undefined && !make) throw new Refused(404);
      const next = join(dir, on ?? name.normalize('NFC'));
      // The disk has one under a name it takes for the same
      if (on === undefined)
        await mkdir(next).catch((e: unknown) => {
          throw codeOf(e) === 'EEXIST' ? new Refused(412) : e;
        });
      else if (!(await there(next)).isDirectory()) throw new Refused(409);
      dir = next;
    }
    const last = names.at(-1) ?? '';
    const on = await find(last);
    const name = on ?? last.normalize('NFC');
    const path = join(dir, name);
    return { dir, name, path, ...(on === undefined ? {} : { found: await there(path) }) };
  }

  /** The place, or undefined where a folder of it is missing */
  private placeIfAny(names: string[]) {
    return this.place(names).catch((e: unknown) => {
      if (e instanceof Refused && e.status === 404) return undefined;
      throw e;
    });
  }

  // ---- Operations ----

  private async read(path: string, limit: number | undefined): Promise<Answer> {
    const p = await this.place(this.names(path));
    if (!p.found?.isFile()) throw new Refused(404);
    // Not through a link put there since
    const file = await open(p.path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const s = await file.stat();
      if (limit === undefined && s.size > MAX_READ) throw new Refused(413);
      const body = Buffer.alloc(Math.min(limit ?? MAX_READ, s.size));
      const { bytesRead } = await file.read(body, 0, body.length, 0);
      return { status: 200, headers: { 'Content-Type': 'application/octet-stream', ETag: versionOf(s), ...((await isReadOnly(p.path)) ? { 'X-NBL-Read-Only': '1' } : {}) }, body: body.subarray(0, bytesRead) };
    } finally {
      await file.close();
    }
  }

  /** Writes over the version in If-Match, or a new file (If-None-Match: *), else 412; its new version */
  private async write(path: string, body: Buffer, headers: Record<string, string>): Promise<string> {
    const over = headers['if-match'];
    if ((over === undefined) !== (headers['if-none-match'] === '*')) throw new Refused(428);
    const names = this.names(path);
    const is = (s: Stats | undefined) => (over === undefined ? !s : !!s?.isFile() && versionOf(s) === over);
    if (!is((await this.placeIfAny(names))?.found)) throw new Refused(412);
    const to = await this.place(names, true);
    // A file its owner made read-only stays as it is
    if (over !== undefined && (await isReadOnly(to.path))) throw new Refused(423);
    // Written beside it, then given its name: the file is never half written, nor read by others before it has its permissions
    const temp = join(to.dir, `${TEMP}${randomUUID()}`);
    try {
      await writeFile(temp, body, { flag: 'wx', mode: 0o600 });
      if (over === undefined) {
        await chmod(temp, 0o666 & ~process.umask());
        await renameToFree(temp, to.path);
      } else {
        const now = await lstat(to.path).catch(missing);
        if (!now || !is(now)) throw new Refused(412);
        await chmod(temp, now.mode);
        await rename(temp, to.path);
      }
    } finally {
      await unlink(temp).catch(missing);
    }
    return versionOf(await lstat(to.path));
  }

  private async move(from: string, to: string): Promise<void> {
    const folder = from.endsWith('/');
    const [fromNames, toNames] = [this.names(from), this.names(to)];
    if (folder !== to.endsWith('/')) throw new Refused(400);
    const src = await this.place(fromNames);
    if (!src.found || src.found.isDirectory() !== folder) throw new Refused(404);
    const there = (await this.placeIfAny(toNames))?.found;
    // Free, or the same entry under another spelling
    if (there && !isSame(there, src.found)) throw new Refused(412);
    if (folder && pathKey(to).startsWith(pathKey(from))) throw new Refused(409);
    const dst = await this.place(toNames, true);
    const path = join(dst.dir, (toNames.at(-1) ?? '').normalize('NFC'));
    // What the disk has there, under a name it takes for the same too
    const on = await lstat(path).catch(missing);
    if (on && !isSame(on, src.found)) throw new Refused(412);
    if (on || folder) await rename(src.path, path);
    else await renameToFree(src.path, path);
    await this.dropEmpty(src.dir);
  }

  /** Each file to the CLI's trash, under the time and its path; one that is not there is skipped */
  private async remove(paths: string[]): Promise<void> {
    const at = join(this.trash, new Date().toISOString().replace(/[:.]/g, '-'), this.name);
    for (const path of paths) {
      const names = this.names(path);
      const p = await this.placeIfAny(names);
      if (!p?.found?.isFile()) continue;
      const to = join(at, ...names);
      await mkdir(dirname(to), { recursive: true });
      await rename(p.path, to).catch(async (e: unknown) => {
        // Another disk
        if (codeOf(e) !== 'EXDEV') throw e;
        await copyFile(p.path, to, constants.COPYFILE_EXCL);
        await unlink(p.path);
      });
      this.trashed++;
      await this.dropEmpty(p.dir);
    }
  }

  /** Where files were deleted to since the last call; undefined when none were */
  tookOut(): string | undefined {
    const any = this.trashed > 0;
    this.trashed = 0;
    return any ? this.trash : undefined;
  }

  /** Folders left empty go too, up to the folder itself: the app sees folders only through their files */
  private async dropEmpty(dir: string): Promise<void> {
    for (let d = dir; d !== this.root; d = dirname(d))
      try {
        await rmdir(d);
      } catch {
        return;
      }
  }

  // ---- Changes made by other programs ----

  private watch() {
    if (this.watcher) return;
    try {
      this.watcher = watch(this.root, { recursive: true }, (_, file) => {
        const names = file?.split(/[\\/]/) ?? [];
        if (names.some((n, i) => isSystem(n) || (i < names.length - 1 && isToolFolder(n)))) return;
        this.changes++;
        for (const wake of this.waiting) wake();
      });
      // The folder is gone, or the system watches no more: every write still checks the version it replaces
      this.watcher.on('error', () => this.close());
    } catch {
      /* the same */
    }
  }

  /** Whether a change comes within ms */
  private changesWithin(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (changed: boolean) => {
        clearTimeout(timer);
        this.waiting.delete(wake);
        resolve(changed);
      };
      const wake = () => done(true);
      // A poll still open as the CLI ends does not hold it
      const timer = setTimeout(() => done(false), ms).unref();
      this.waiting.add(wake);
    });
  }

  private async changedAfter(after: number): Promise<number> {
    if (this.changes <= after && !(await this.changesWithin(POLL_MS))) return this.changes;
    const end = Date.now() + SETTLE_MAX_MS;
    while (Date.now() < end && (await this.changesWithin(SETTLE_MS)));
    return this.changes;
  }
}

const json = (v: object): Answer => ({ status: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(v) });
