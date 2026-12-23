import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fieldsOf, listOf } from '../src/lib/parse';
import { nameProblem } from '../src/lib/vfs/names';
import { Folder, isSecret, shownName } from './files';

/** The disk has no links, as exFAT */
let noLinks = false;
vi.mock('node:fs/promises', async (real) => {
  const fs = await real<typeof import('node:fs/promises')>();
  return { ...fs, link: async (from: string, to: string) => (noLinks ? Promise.reject(Object.assign(new Error('ENOTSUP'), { code: 'ENOTSUP' })) : fs.link(from, to)) };
});

let dir = '';
let folder: Folder;
beforeEach(async () => {
  noLinks = false;
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'nbl-files-')));
  mkdirSync(join(dir, 'work/docs'), { recursive: true });
  writeFileSync(join(dir, 'outside.txt'), 'outside');
  writeFileSync(join(dir, 'work/a.md'), 'one');
  writeFileSync(join(dir, 'work/docs/b.md'), 'two');
  folder = await Folder.at(join(dir, 'work'), join(dir, 'trash'));
});
afterEach(() => {
  folder.close();
  rmSync(dir, { recursive: true, force: true });
});

const call = async (method: string, endpoint: string, params: Record<string, string> = {}, body = '', headers: Record<string, string> = {}) => {
  const a = await folder.answer({ method, url: new URL(`https://app.nbl.localhost/__files/${endpoint}?${new URLSearchParams(params)}`), headers, body: Buffer.from(body) });
  return { status: a.status, etag: a.headers?.ETag, body: a.body?.toString() ?? '' };
};
const read = (path: string) => call('GET', 'read', { path });
const paths = async () => listOf(fieldsOf(JSON.parse((await call('GET', 'list')).body)).files).map((f) => fieldsOf(f).path);
const NEW = { 'if-none-match': '*' };

it('lists the files under the name of the folder, without tools, links and secrets, and says which secrets it left out', async () => {
  for (const d of ['.git', 'node_modules/x', 'docs/.cache']) mkdirSync(join(dir, 'work', d), { recursive: true });
  for (const f of ['.git/config', 'node_modules/x/i.js', 'docs/.cache/c', '.env', '.env.example', 'docs/server.pem', '.gitignore', '.DS_Store']) writeFileSync(join(dir, 'work', f), 'x');
  symlinkSync(join(dir, 'outside.txt'), join(dir, 'work/link.txt'));
  symlinkSync(dir, join(dir, 'work/up'));
  expect(await paths()).toEqual(['work/.env.example', 'work/.gitignore', 'work/a.md', 'work/docs/b.md']);
  expect((await folder.list()).secrets).toEqual(['.env', 'docs/server.pem']);
});

describe('stays in the folder', () => {
  it.each(['work/../outside.txt', '../outside.txt', 'outside.txt', 'other/a.md', 'work/docs/../../outside.txt', '/etc/hosts', 'work//a.md', 'work/./a.md', 'work/a\0.md', 'work/..\\outside.txt', 'work'])('refuses the path %j', async (path) => {
    expect((await read(path)).status).toBe(400);
    expect((await call('PUT', 'write', { path }, 'x', NEW)).status).toBe(400);
    expect(readFileSync(join(dir, 'outside.txt'), 'utf8')).toBe('outside');
  });

  it('follows no link, of a file or a folder, to read, write, move or delete', async () => {
    symlinkSync(join(dir, 'outside.txt'), join(dir, 'work/link.txt'));
    symlinkSync(dir, join(dir, 'work/up'));
    for (const path of ['work/link.txt', 'work/up/outside.txt']) {
      expect((await read(path)).status, path).toBe(403);
      expect((await call('PUT', 'write', { path }, 'x', NEW)).status, path).toBe(403);
      expect((await call('POST', 'move', { from: path, to: 'work/got.txt' })).status, path).toBe(403);
      expect((await call('POST', 'trash', {}, JSON.stringify([path]))).status, path).toBe(403);
    }
    expect((await call('PUT', 'write', { path: 'work/up/new.txt' }, 'x', NEW)).status).toBe(403);
    expect((await call('POST', 'move', { from: 'work/a.md', to: 'work/up/a.md' })).status).toBe(403);
    expect(readdirSync(dir).sort()).toEqual(['outside.txt', 'work']);
    expect(readFileSync(join(dir, 'outside.txt'), 'utf8')).toBe('outside');
  });

  it('neither reads nor writes a secret or what tools keep, by any spelling', async () => {
    writeFileSync(join(dir, 'work/.env'), 'KEY=1');
    for (const path of ['work/.env', 'work/.ENV', 'work/docs/id_rsa', 'work/.git/config', 'work/node_modules/x.js', 'work/.nbl-x']) {
      expect((await read(path)).status, path).toBe(400);
      expect((await call('PUT', 'write', { path }, 'x', NEW)).status, path).toBe(400);
    }
    expect((await call('POST', 'move', { from: 'work/.env', to: 'work/seen.txt' })).status).toBe(400);
    expect((await call('POST', 'move', { from: 'work/a.md', to: 'work/.env.local' })).status).toBe(400);
    expect(readFileSync(join(dir, 'work/.env'), 'utf8')).toBe('KEY=1');
  });
});

describe('writes', () => {
  it('a new file, with its folders, and over the version it was read at, keeping its permissions', async () => {
    expect((await call('PUT', 'write', { path: 'work/x/y/new.md' }, 'new', NEW)).status).toBe(200);
    expect(readFileSync(join(dir, 'work/x/y/new.md'), 'utf8')).toBe('new');
    execFileSync('chmod', ['755', join(dir, 'work/a.md')]);
    const { etag = '', body } = await read('work/a.md');
    expect(body).toBe('one');
    expect((await call('PUT', 'write', { path: 'work/a.md' }, 'changed', { 'if-match': etag })).status).toBe(200);
    expect(readFileSync(join(dir, 'work/a.md'), 'utf8')).toBe('changed');
    expect(statSync(join(dir, 'work/a.md')).mode & 0o777).toBe(0o755);
    expect(readdirSync(join(dir, 'work')).filter((n) => n.startsWith('.nbl-'))).toEqual([]);
  });

  it('not over what another program changed since, nor over a file it does not know, nor without saying which', async () => {
    const { etag = '' } = await read('work/a.md');
    writeFileSync(join(dir, 'work/a.md'), 'theirs');
    expect((await call('PUT', 'write', { path: 'work/a.md' }, 'mine', { 'if-match': etag })).status).toBe(412);
    expect((await call('PUT', 'write', { path: 'work/A.md' }, 'mine', NEW)).status).toBe(412);
    expect((await call('PUT', 'write', { path: 'work/a.md' }, 'mine')).status).toBe(428);
    expect(readFileSync(join(dir, 'work/a.md'), 'utf8')).toBe('theirs');
    expect(readdirSync(join(dir, 'work')).sort()).toEqual(['a.md', 'docs']);
  });
});

it('moves a file or a folder to a free path only', async () => {
  expect((await call('POST', 'move', { from: 'work/a.md', to: 'work/docs/b.md' })).status).toBe(412);
  expect((await call('POST', 'move', { from: 'work/docs/', to: 'work/docs/in/' })).status).toBe(409);
  expect((await call('POST', 'move', { from: 'work/docs/', to: 'work/texts/' })).status).toBe(200);
  expect((await call('POST', 'move', { from: 'work/a.md', to: 'work/texts/A.md' })).status).toBe(200);
  expect(await paths()).toEqual(['work/texts/A.md', 'work/texts/b.md']);
});

it('puts a deleted file in the trash, and says where', async () => {
  expect(folder.tookOut()).toBeUndefined();
  expect((await call('POST', 'trash', {}, JSON.stringify(['work/docs/b.md', 'work/gone.md']))).status).toBe(200);
  expect(await paths()).toEqual(['work/a.md']);
  expect(existsSync(join(dir, 'work/docs'))).toBe(false);
  const [at = ''] = readdirSync(join(dir, 'trash'));
  expect(readFileSync(join(dir, 'trash', at, 'work/docs/b.md'), 'utf8')).toBe('two');
  expect(folder.tookOut()).toBe(join(dir, 'trash'));
  expect(folder.tookOut()).toBeUndefined();
});

it('replaces nothing the disk takes for the same name, nor what was made there meanwhile', async () => {
  // On a disk that takes ſ for s (macOS) the first two are taken; on another they are names of their own
  const folds = !!statSync(join(dir, 'work/a.md').replace('a.md', 'A.MD'), { throwIfNoEntry: false });
  writeFileSync(join(dir, 'work/secret.txt'), 'theirs');
  mkdirSync(join(dir, 'work/strasse'));
  expect((await call('POST', 'move', { from: 'work/a.md', to: 'work/\u017fecret.txt' })).status).toBe(folds ? 412 : 200);
  expect((await call('POST', 'move', { from: 'work/docs/', to: 'work/stra\u00dfe/' })).status).toBe(folds ? 412 : 200);
  expect(readFileSync(join(dir, 'work/secret.txt'), 'utf8')).toBe('theirs');
  // Made between the look and the move
  for (let turns = 0; turns < 40; turns++) {
    writeFileSync(join(dir, 'work/m.txt'), 'model');
    const moved = call('POST', 'move', { from: 'work/m.txt', to: 'work/n.txt' });
    for (let k = 0; k < turns % 12; k++) await new Promise((r) => setImmediate(r));
    const wrote = await Promise.resolve().then(() => writeFileSync(join(dir, 'work/n.txt'), 'theirs', { flag: 'wx' })).then(() => true, () => false);
    const { status } = await moved;
    if (wrote) expect([status, readFileSync(join(dir, 'work/n.txt'), 'utf8')]).toEqual([412, 'theirs']);
    rmSync(join(dir, 'work/n.txt'));
    rmSync(join(dir, 'work/m.txt'), { force: true });
  }
});

it('makes and moves files on a disk with no links', async () => {
  noLinks = true;
  expect((await call('PUT', 'write', { path: 'work/new.md' }, 'new', NEW)).status).toBe(200);
  expect((await call('POST', 'move', { from: 'work/new.md', to: 'work/a.md' })).status).toBe(412);
  const { etag = '' } = await read('work/new.md');
  expect((await call('POST', 'move', { from: 'work/new.md', to: 'work/moved.md' })).status).toBe(200);
  // Still the version it was: what is written over it next names it
  expect((await call('PUT', 'write', { path: 'work/moved.md' }, 'newer', { 'if-match': etag })).status).toBe(200);
  expect(readFileSync(join(dir, 'work/moved.md'), 'utf8')).toBe('newer');
  expect(readdirSync(join(dir, 'work')).sort()).toEqual(['a.md', 'docs', 'moved.md']);
});

it("leaves git's file of a worktree alone, and says which files the app cannot take", async () => {
  for (const f of ['.git', 'what?.md', 'aux.c']) writeFileSync(join(dir, 'work', f), 'x');
  mkdirSync(join(dir, 'work/a: b'));
  expect((await call('PUT', 'write', { path: 'work/docs/.git' }, 'gitdir: ../x', NEW)).status).toBe(400);
  expect((await folder.list()).unfit).toEqual(['a: b/', 'aux.c', 'what?.md']);
  expect(await paths()).toEqual(['work/a.md', 'work/docs/b.md']);
});

it('keeps a read-only file, and shows a private one to nobody while it is written', async () => {
  writeFileSync(join(dir, 'work/ro.txt'), 'x', { mode: 0o444 });
  expect((await call('PUT', 'write', { path: 'work/ro.txt' }, 'y', { 'if-match': (await read('work/ro.txt')).etag ?? '' })).status).toBe(423);
  const told = async (path: string) => (await folder.answer({ method: 'GET', url: new URL(`https://x/__files/read?path=${path}&limit=0`), headers: {}, body: Buffer.alloc(0) })).headers?.['X-NBL-Read-Only'];
  expect([await told('work/ro.txt'), await told('work/a.md')]).toEqual(['1', undefined]);
  expect(readFileSync(join(dir, 'work/ro.txt'), 'utf8')).toBe('x');
  writeFileSync(join(dir, 'work/own.txt'), 'x', { mode: 0o600 });
  const { etag = '' } = await read('work/own.txt');
  const modes = new Set<number>();
  let done = false;
  const wrote = call('PUT', 'write', { path: 'work/own.txt' }, 'z'.repeat(20e6), { 'if-match': etag }).then(() => (done = true));
  while (!done) {
    for (const n of readdirSync(join(dir, 'work'))) if (n.startsWith('.nbl-')) modes.add((statSync(join(dir, 'work', n), { throwIfNoEntry: false })?.mode ?? 0o600) & 0o777);
    await new Promise((r) => setImmediate(r));
  }
  await wrote;
  expect([...modes]).toEqual([0o600]);
});

it('tells of a change another program made', async () => {
  const { at } = fieldsOf(JSON.parse((await call('GET', 'list')).body));
  const told = call('GET', 'changes', { after: String(at) });
  writeFileSync(join(dir, 'work/a.md'), 'theirs');
  expect(Number(fieldsOf(JSON.parse((await told).body)).at)).toBeGreaterThan(Number(at));
});

it('holds no program that ends while a change is waited for', async () => {
  const { at } = fieldsOf(JSON.parse((await call('GET', 'list')).body));
  const before = process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
  void call('GET', 'changes', { after: String(at) });
  expect(process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length).toBe(before);
});

it('knows secrets by their names, and the examples made to be copied', () => {
  expect(['.env', '.env.local', '.env.production', '.env~', '.env-prod', '.env_local', '..env.swp', 'cert.PEM', 'app.key', 'key.p8', 'id_ed25519', 'id_rsa.bak', 'id_rsa_work', 'id_r\u017fa', '.\u200cenv', '.npmrc', '.netrc', '.my.cnf', '.pypirc~', '.vault-token', '.bash_history', '.git-credentials.bak', 'credentials.json', 'client_secret_1.apps.json', 'terraform.tfvars'].filter((n) => !isSecret(n))).toEqual([]);
  expect(['.env.example', '.env.local.example', '.env.sample', '.env-example', 'credentials.ts', 'terraform.tfvars.example', 'history.md', 'env.ts', 'keys.ts', 'id_rsa.pub', 'monkey', '.gitignore'].filter(isSecret)).toEqual([]);
});

it('names the folder as the app can', () => {
  expect(['/a/my app', '/a/.config', '/a/日本語', '/a/x:y*z', '/a/...', '/a/aux'].map(shownName)).toEqual(['my app', 'config', '日本語', 'x-y-z', 'folder', 'aux_']);
  for (const end of [' b', '. b', '\u{20000}b']) expect(nameProblem(shownName(`/a/${'a'.repeat(59)}${end}`))).toBeNull();
  expect(shownName(`/a/${'a'.repeat(59)}\u{20000}b`)).toBe('a'.repeat(59));
});
