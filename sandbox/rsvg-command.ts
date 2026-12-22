// rsvg-convert (SVG to PNG), added to the shell's commands by its worker (shell-host.ts) as gltf-transform is. What it
// does is a module of the app's (svg-engine.ts), fetched when a line first runs it: its half here reads and writes
// (svg-command.ts), its half on the sandbox page draws (svg-page.ts), as a worker cannot draw an SVG.
import { isRecord } from '../src/lib/parse';
import type { Command } from '../src/lib/shell/types';
import type { rsvgConvert } from './svg-command';

export const USAGE = 'rsvg-convert [-w WIDTH] [-h HEIGHT] [-a] [-z ZOOM] [-b COLOR] [-o OUT.png] [FILE.svg]';

/** toPage: hands the page a port, on which it answers with the module's text and then draws. sees: as render's */
export function rsvgCommand(toPage: ((port: MessagePort) => void) | undefined, sees: boolean): Command {
  return {
    name: 'rsvg-convert',
    summary: 'draw an SVG into a PNG',
    usage: USAGE,
    async run(ctx) {
      const { port1, port2 } = new MessageChannel();
      try {
        const text = await new Promise<unknown>((resolve, reject) => {
          if (!toPage) return reject(new Error('there is no page to draw on'));
          port1.onmessage = (e: MessageEvent) => resolve(e.data);
          toPage(port2);
        });
        if (typeof text !== 'string') throw new Error(isRecord(text) ? String(text.error) : 'the page gave no module');
        const url = URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
        const m: unknown = await import(/* @vite-ignore */ url);
        URL.revokeObjectURL(url);
        const run: unknown = m && typeof m === 'object' ? Reflect.get(m, 'rsvgConvert') : undefined;
        if (typeof run !== 'function') throw new Error('the module has no rsvgConvert');
        const code: unknown = await Reflect.apply(run, undefined, [ctx, port1, sees] satisfies Parameters<typeof rsvgConvert>);
        return typeof code === 'number' ? code : 1;
      } catch (e) {
        await ctx.stderr.write(`rsvg-convert: could not be loaded (${e instanceof Error ? e.message : String(e)})\n`);
        return 1;
      } finally {
        port1.close();
      }
    }
  };
}
