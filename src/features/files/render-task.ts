// The task that makes a video of a scene's animation (the shell's render --frames … &, and the scene editor's): how it is
// kept, run and told. What starts it and makes the video loads when a line uses the shell, or the editor opens
// (state/render.ts).
import { formatBytes } from '../../lib/i18n';
import { catalogFile } from '../../lib/db/catalog';
import { userPath } from '../../lib/model-path';
import { isInside } from '../../lib/paths';
import { registerTaskRunner } from '../../state/tasks';
import { workDirOf } from './state/workdir';

export const RENDER_TASK = 'render';

/** A video asked for; its scene is kept in memory only */
export interface RenderTask {
  /** The command (none: the user asked for it in the editor) */
  title?: string;
  /** Where the video goes, from the conversation's working folder; of one asked for in the editor, its name */
  out: string;
  frames: number;
  fps: number;
  width: number;
  height: number;
  /** Why three.js drew it, where the path tracer did not ('': no reason known) */
  rasterized?: string;
}

declare module '../../lib/db/schema' {
  interface TaskRecord {
    /** A task that makes a video of a scene */
    render?: RenderTask;
  }
}

/** One at a time: they share this device's GPU */
registerTaskRunner(RENDER_TASK, {
  ready: () => true,
  // Its scene is gone with the page
  resumable: () => false,
  run: async (t, c) => (await import('./state/render')).runRender(t, c),
  atOnce: 1,
  named: (x) => ({ kind: '', title: ('render' in x && x.render?.title) || '' }),
  wrote(card) {
    if (!('render' in card) || !card.render) return undefined;
    const r = card.render;
    const f = catalogFile(card.fileId);
    if (!f) return undefined;
    const dir = workDirOf(card.conversationId ?? '');
    const about = [`${r.frames} frames`, `${Number((r.frames / r.fps).toFixed(1))} s`, `${r.width}×${r.height}`, formatBytes(f.bytes), ...(r.rasterized === undefined ? [] : [`rasterized, without shadows or refraction${r.rasterized && `: ${r.rasterized}`}`])];
    return { path: dir && isInside(f.path, dir) ? userPath(f.path) : `"${f.path}" of the Files tab, outside the working folder`, about: about.join(', ') };
  },
  again: (how) => (how === 'stopped' ? 'Do not start it again unless the user asks.' : how === 'lost' ? 'It cannot be resumed; running the command again starts from the beginning.' : '')
});
