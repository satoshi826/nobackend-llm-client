// jobs, kill and wait: a conversation's tasks (the app's src/state/tasks.ts) as the shell's worker (shell-host.ts) gives
// them. What the line stops, the app stops once the line has ended.
import type { Command } from '../src/lib/shell/types';
import type { RunningTask } from './shell-protocol';

/** The line ends with its task running: what to do meanwhile, in place of waiting or looking again */
const TOLD = 'Do not wait or look again: end your answer, and you are told when one ends.';

/** Said of the calls' tasks only: one the user started is not listed, and the model is not told that it runs */
const OWN = 'started by a call of this conversation';

/** running: the tasks that calls of the conversation started and that have not ended; starting: those this line starts, as it goes; stop: takes the number of one to stop */
export function taskCommands(running: readonly RunningTask[], starting: readonly { title: string }[], stop: (n: number) => void): Command[] {
  const stopped = new Set<number>();
  return [
    {
      name: 'jobs',
      summary: 'list the tasks that run in the background (a command with & starts one)',
      usage: 'jobs',
      async run(ctx) {
        const left = [...running.filter((t) => !stopped.has(t.n)).map((t) => `[${t.n}] ${t.state}  ${t.title}`), ...starting.map((t) => `[new] starts when this line ends  ${t.title}`)];
        await ctx.stdout.write(left.length ? `${left.join('\n')}\n${TOLD}\n` : `no task ${OWN} is running\n`);
        return 0;
      }
    },
    {
      name: 'kill',
      summary: 'stop tasks that run in the background, by their numbers',
      usage: 'kill N...',
      async run(ctx) {
        // The signal a process would be sent is nothing to a task
        const asked = ctx.argv.slice(1).filter((a) => !a.startsWith('-'));
        if (!asked.length) {
          await ctx.stderr.write('kill: which task? jobs lists them by number\n');
          return 2;
        }
        let code = 0;
        for (const a of asked) {
          const n = Number(a.replace(/^%/, ''));
          if (running.some((t) => t.n === n) && !stopped.has(n)) {
            stopped.add(n);
            stop(n);
          } else {
            await ctx.stderr.write(`kill: ${a}: no task of this number ${OWN} is running\n`);
            code = 1;
          }
        }
        return code;
      }
    },
    {
      name: 'wait',
      summary: 'not here: you are told when a task ends',
      usage: 'wait',
      async run(ctx) {
        await ctx.stderr.write(`wait: a line cannot stay open for a task. ${TOLD}\n`);
        return 1;
      }
    }
  ];
}
