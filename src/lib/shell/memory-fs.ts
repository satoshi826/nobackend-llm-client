// A ShellFs in memory (tests, and a shell with no store behind it): case-sensitive, as a Linux disk is.
import { FsError, type ShellFs, type ShellStat } from './types';

type Entry = { kind: 'file'; data: Uint8Array; mtime: number } | { kind: 'dir'; mtime: number };

export class MemoryFs implements ShellFs {
  readonly entries = new Map<string, Entry>([['/', { kind: 'dir', mtime: 0 }]]);
  /** The clock: every change is one tick later, so -newer and ls -t have an order */
  private clock = 1;

  /** Files by absolute path ('/w/a.txt': 'text'); their folders are made */
  constructor(files: Record<string, string | Uint8Array> = {}) {
    for (const [p, d] of Object.entries(files)) {
      const parts = p.split('/').filter(Boolean);
      for (let i = 1; i < parts.length; i++) {
        const dir = `/${parts.slice(0, i).join('/')}`;
        if (!this.entries.has(dir)) this.entries.set(dir, { kind: 'dir', mtime: this.clock++ });
      }
      this.entries.set(p, { kind: 'file', data: typeof d === 'string' ? new TextEncoder().encode(d) : d, mtime: this.clock++ });
    }
  }

  private parent(p: string) {
    return p.slice(0, p.lastIndexOf('/')) || '/';
  }

  /** The entry at a path; ENOTDIR when a folder on the way is a file */
  private at(p: string): Entry | undefined {
    const parts = p.split('/').filter(Boolean);
    for (let i = 1; i < parts.length; i++) if (this.entries.get(`/${parts.slice(0, i).join('/')}`)?.kind === 'file') throw new FsError('ENOTDIR');
    return this.entries.get(p);
  }

  private statOf(e: Entry): ShellStat {
    return { kind: e.kind, size: e.kind === 'file' ? e.data.length : 0, mtime: e.mtime, mode: e.kind === 'dir' ? 0o755 : 0o644, owner: 'user' };
  }

  /** The folder a new entry goes in: it must be there */
  private folderOf(p: string) {
    const d = this.at(this.parent(p));
    if (!d) throw new FsError('ENOENT');
    if (d.kind !== 'dir') throw new FsError('ENOTDIR');
  }

  async stat(p: string) {
    const e = this.at(p);
    return e ? this.statOf(e) : null;
  }

  async readdir(p: string) {
    const e = this.at(p);
    if (!e) throw new FsError('ENOENT');
    if (e.kind !== 'dir') throw new FsError('ENOTDIR');
    const prefix = p === '/' ? '/' : `${p}/`;
    return [...this.entries]
      .filter(([k]) => k !== '/' && k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
      .map(([k, v]) => ({ name: k.slice(prefix.length), stat: this.statOf(v) }));
  }

  async read(p: string) {
    const e = this.at(p);
    if (!e) throw new FsError('ENOENT');
    if (e.kind !== 'file') throw new FsError('EISDIR');
    return e.data;
  }

  async write(p: string, data: Uint8Array, o?: { append?: boolean }) {
    const e = this.at(p);
    if (e?.kind === 'dir') throw new FsError('EISDIR');
    if (!e) this.folderOf(p);
    const before = o?.append && e?.kind === 'file' ? e.data : new Uint8Array();
    const all = new Uint8Array(before.length + data.length);
    all.set(before);
    all.set(data, before.length);
    this.entries.set(p, { kind: 'file', data: all, mtime: this.clock++ });
  }

  async problemOf(_sizes: ReadonlyMap<string, number>): Promise<string | undefined> {
    return undefined;
  }

  async mkdir(p: string) {
    if (this.at(p)) throw new FsError('EEXIST');
    this.folderOf(p);
    this.entries.set(p, { kind: 'dir', mtime: this.clock++ });
  }

  async rename(from: string, to: string) {
    const e = this.at(from);
    if (!e) throw new FsError('ENOENT');
    const t = this.at(to);
    if (t?.kind === 'dir') throw new FsError('EISDIR');
    if (t && e.kind === 'dir') throw new FsError('ENOTDIR');
    if (to.startsWith(`${from}/`)) throw new FsError('EINVAL');
    this.folderOf(to);
    for (const [k, v] of Array.from(this.entries)) {
      if (k !== from && !k.startsWith(`${from}/`)) continue;
      this.entries.delete(k);
      this.entries.set(to + k.slice(from.length), v);
    }
  }

  async copy(from: string, to: string) {
    const data = await this.read(from);
    await this.write(to, data.slice());
  }

  async remove(p: string) {
    const e = this.at(p);
    if (!e) throw new FsError('ENOENT');
    if (e.kind === 'dir' && (await this.readdir(p)).length) throw new FsError('ENOTEMPTY');
    this.entries.delete(p);
  }
}
