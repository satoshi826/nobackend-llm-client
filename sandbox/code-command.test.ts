// Before a command runs code: what is checked against what the user was shown is what the run is given.
import { describe, expect, it } from 'vitest';
import { fake } from '../src/test-fakes';
import type { CommandContext, ShellFs, ShellStat, Sink } from '../src/lib/shell/types';
import { MemoryFs } from '../src/lib/shell/memory-fs';
import { applyEdits, toRun, type CodeHost } from './code-command';
import { codeKey, type CodeScript } from './shell-protocol';

const bytes = (s: string) => new TextEncoder().encode(s);
const stat = fake<ShellStat>({ kind: 'file', size: 1 });

/** /x.js, holding the next text at each read of it (the last from then on), as when another command of the pipeline writes it */
function pipeline(...texts: string[]) {
  const said: string[] = [];
  const ctx = fake<CommandContext>({
    argv: ['node', 'x.js'],
    fs: fake<ShellFs>({ readdir: async () => [{ name: 'x.js', stat }], read: async () => bytes((texts.length > 1 ? texts.shift() : texts[0]) ?? '') }),
    stderr: fake<Sink>({ write: async (s: string | Uint8Array) => void said.push(String(s)) })
  });
  return { ctx, said };
}
const script: CodeScript = { argv: ['node', 'x.js'], kind: 'file', path: '/x.js' };
const host = (shown: string): CodeHost => ({ mode: 'run', record: () => {}, mayRun: (s) => codeKey(s) === codeKey({ ...script, text: shown }), printed: () => {}, first: [] });

describe('toRun', () => {
  it('gives the run the bytes it checked, though the file changes meanwhile', async () => {
    const { ctx } = pipeline('shown', 'other');
    expect(await toRun(ctx, host('shown'), [script])).toMatchObject({ files: { '/x.js': bytes('shown') } });
  });

  it('holds a run back whose file is not the one shown, and says how to run it', async () => {
    const { ctx, said } = pipeline('other', 'shown');
    expect(await toRun(ctx, host('shown'), [script])).toBe(126);
    expect(said.join('')).toMatch(/^node: not run: .* run it in a line of its own after this one\n$/);
  });
});

describe('applyEdits', () => {
  it('makes none of what a run changed when there is no room for all it wrote: an earlier scene stays whole', async () => {
    const fs = new MemoryFs({ '/w/scene.gltf': 'old', '/w/scene.bin': 'old', '/w/a.txt': 'a' });
    const said: string[] = [];
    const ctx = fake<CommandContext>({ argv: ['blender'], fs, stderr: fake<Sink>({ write: async (s: string | Uint8Array) => void said.push(String(s)) }) });
    const edits = [
      { op: 'rename' as const, from: '/w/a.txt', to: '/w/b.txt' },
      { op: 'write' as const, path: '/w/scene.gltf', data: bytes('new') },
      { op: 'write' as const, path: '/w/scene.bin', data: new Uint8Array(3 << 20) }
    ];
    fs.fits = async () => false;
    expect(await applyEdits(ctx, edits, 0)).toBe(1);
    expect([...fs.entries.keys()].sort()).toEqual(['/', '/w', '/w/a.txt', '/w/scene.bin', '/w/scene.gltf']);
    expect(await fs.read('/w/scene.gltf')).toEqual(bytes('old'));
    expect(said.join('')).toBe('blender: nothing it changed in files is kept: the files one command line writes may hold 50.0 MB together, and it wrote 3.0 MB: /w/scene.bin (3.0 MB), /w/scene.gltf (0.0 MB). Write smaller files, or fewer in one line\n');
    fs.fits = async () => true;
    expect(await applyEdits(ctx, edits, 0)).toBe(0);
    expect(await fs.read('/w/scene.gltf')).toEqual(bytes('new'));
  });
});
