// sleep, as GNU coreutils has it: seconds with fractions, the suffixes s, m, h and d, several times added up. Its host
// says how long a line may run: a longer wait is refused at once, not begun.
import { usageError } from '../io';
import type { Command } from '../types';

const UNITS: Record<string, number> = { '': 1, s: 1, m: 60, h: 3600, d: 86400 };
/** The longest a timer takes, in ms */
const LONGEST = 2 ** 31 - 1;

/** The seconds a time gives, or undefined where it is not one */
function secondsOf(time: string): number | undefined {
  const [, number, unit = ''] = /^\+?((?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?|inf(?:inity)?)([smhd]?)$/i.exec(time) ?? [];
  const scale = UNITS[unit];
  if (number === undefined || scale === undefined) return undefined;
  return (/^inf/i.test(number) ? Infinity : Number(number)) * scale;
}

/** limitMs: how long the line may run (none: until its signal); waits: false where the line is only looked at, and runs again */
export function sleepCommand({ limitMs = Infinity, waits = true }: { limitMs?: number; waits?: boolean } = {}): Command {
  return {
    name: 'sleep',
    summary: 'wait for some seconds, within the time the line has',
    usage: 'sleep NUMBER[smhd]...',
    async run(ctx) {
      const times = ctx.argv.slice(1).filter((a, i) => i || a !== '--');
      const option = ctx.argv[1] === '--' ? undefined : times.find((a) => /^-./.test(a));
      if (option) return usageError(ctx, option.startsWith('--') ? `unrecognized option '${option}'` : `invalid option -- '${option[1]}'`);
      if (!times.length) return usageError(ctx, 'missing operand');
      const wrong = times.filter((a) => secondsOf(a) === undefined);
      if (wrong.length) return usageError(ctx, wrong.map((a) => `invalid time interval '${a}'`).join('\nsleep: '));
      if (!waits) return 0;
      const seconds = times.reduce((sum, a) => sum + (secondsOf(a) ?? 0), 0);
      if (seconds * 1000 > limitMs) {
        await ctx.stderr.write(`sleep: ${seconds} s is longer than the line may run (${limitMs / 1000} s)\n`);
        return 1;
      }
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, Math.min(seconds * 1000, LONGEST));
        ctx.signal.addEventListener('abort', () => (clearTimeout(timer), reject(ctx.signal.reason)), { once: true });
      });
      return 0;
    }
  };
}
