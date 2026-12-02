// Runs one command line of the shell (src/lib/shell) in the sandbox, on the tree the app gave (overlay.ts), reading
// files over the job's port as commands ask for them, and answers with what it printed and what it changed.
import { COMMANDS, FsError, makeShell, type Errno } from '../src/lib/shell';
import { OverlayFs } from './overlay';
import type { ReadAnswer, ReadRequest, ShellJob, WireResult } from './shell-protocol';

export async function runJob(job: ShellJob, port: MessagePort): Promise<WireResult> {
  const waiting = new Map<number, { resolve(data: Uint8Array): void; reject(e: Error): void }>();
  let last = 0;
  port.onmessage = (e: MessageEvent<ReadAnswer>) => {
    const w = waiting.get(e.data.n);
    waiting.delete(e.data.n);
    if ('data' in e.data) w?.resolve(e.data.data);
    else w?.reject(new FsError(e.data.code as Errno, e.data.message));
  };
  const read = (id: string) =>
    new Promise<Uint8Array>((resolve, reject) => {
      waiting.set(++last, { resolve, reject });
      port.postMessage({ n: last, id } satisfies ReadRequest);
    });
  try {
    const fs = new OverlayFs(job.tree, job.scratch, read);
    const missing = new Map(Object.entries(job.missing));
    const shell = makeShell({ commands: COMMANDS, missing: (name) => missing.get(name), limits: job.limits });
    const r = await shell.run(job.line, { fs, cwd: job.cwd, env: job.env, tty: job.tty, signal: new AbortController().signal });
    return { ...r, changes: fs.changes() };
  } catch (e) {
    return { error: String((e as Error)?.stack ?? e) };
  } finally {
    port.close();
  }
}
