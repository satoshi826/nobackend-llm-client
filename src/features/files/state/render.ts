// Starting, making and storing the video a line of the shell (render --frames … &) or the user, in the scene editor, asks
// for, as a task (render-task.ts)
import { storeBytes, type NewBytes } from '../../../lib/db/files';
import { catalogFile, isTemporary } from '../../../lib/db/catalog';
import { newId } from '../../../lib/db/repo';
import type { Conversation, TaskRecord } from '../../../lib/db/schema';
import { userPath } from '../../../lib/model-path';
import { baseName, folderOf, isInside, pathKey } from '../../../lib/paths';
import { messageOf } from '../../../lib/parse';
import { VIDEO_SAMPLES, type RunningTask, type VideoJob } from '../../../lib/sandbox/shell';
import type { VideoScene } from '../../../lib/sandbox/view-3d.on-use';
import { activeTasks, startForCall, startFromFile, stopTask, taskProgress, type TaskContext, type TaskResult } from '../../../state/tasks';
import { conversations } from '../../../state/conversations';
import { showToast } from '../../../state/toast';
import { t as text } from '../messages';
import { RENDER_TASK, type RenderTask } from '../render-task';
import { workDirOf } from './workdir';

/** What each task that has not ended draws, by its id */
const jobs = new Map<string, VideoScene>();

const minutes = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min`);

const stateOf = (t: TaskRecord) => {
  if (t.startedAt === undefined) return 'waiting';
  const share = taskProgress.peek().get(t.id);
  return `${Math.round((share ?? 0) * 100)}% after ${minutes(Date.now() - t.startedAt)}`;
};

/** A conversation's tasks as its model's line lists, starts and stops them. messageId: the answer the line is of */
export function renderTasks(conv: Conversation, messageId: string) {
  const own = () => activeTasks.peek().filter((t) => t.conversationId === conv.id && t.call);
  /** Those it stopped here, which may take a moment to end */
  const stopped = new Set<string>();
  return {
    running: (): RunningTask[] => own().map((t) => ({ n: t.call?.n ?? 0, state: stateOf(t), title: t.render?.title ?? '' })),
    async start(job: VideoJob, callId: string): Promise<string> {
      try {
        return await start(job, callId, conv, messageId, own().filter((t) => !stopped.has(t.id)));
      } catch (e) {
        return `[Not started: ${job.title}. ${messageOf(e)}.]`;
      }
    },
    async stop(n: number): Promise<string> {
      const t = own().find((x) => x.call?.n === n);
      if (!t) return `[Task ${n} had ended already.]`;
      stopped.add(t.id);
      await stopTask(t.id, true);
      return `[Task ${n} stopped. It wrote no file.]`;
    }
  };
}

/** beside: the tasks its calls started that go on or wait */
async function start(job: VideoJob, callId: string, conv: Conversation, messageId: string, beside: readonly TaskRecord[]): Promise<string> {
  const dir = workDirOf(conv.id);
  const path = job.out.replace(/^\/user\//, '');
  if (!dir || path === job.out || !isInside(path, dir)) throw new Error(`A task writes in the working folder only${dir && ` (${userPath(dir)})`}`);
  const same = beside.find((t) => t.render && pathKey(t.render.out) === pathKey(path.slice(dir.length)));
  if (same?.call) throw new Error(`Task ${same.call.n} ("${same.render?.title}") has not ended and writes ${job.out} already. Leave it to that one, write to another name, or stop it first (\`kill ${same.call.n}\`)`);
  const { h264Of, notPlayed } = await import('../../../lib/sandbox/view-3d.on-use');
  if (!(await h264Of(job))) throw new Error('This browser cannot make an H.264 video of that size: draw the frames as pictures instead, or tell the user');
  const still = await notPlayed(job);
  const n = await startForCall({ ...taskOf(job, { title: job.title, out: path.slice(dir.length) }), conversationId: conv.id, messageId }, callId);
  return `[Task ${n} started: ${job.title} (${job.to - job.from + 1} frames of ${job.width}×${job.height}). It goes on after this line, and after your answer ends. It writes ${job.out} when it ends; the file is not there until then. You are told here when it ends: do not wait for it or check on it. Do what does not need the file now, or end your answer. \`kill ${n}\` stops it.${still.length ? ` Not played in it, though animated: ${still.join(', ')}.` : ''}]`;
}

/** The row of a new task, whose job is kept until it ends */
function taskOf(job: VideoScene, o: Pick<RenderTask, 'title' | 'out'>): TaskRecord {
  const live = new Set(activeTasks.peek().map((t) => t.id));
  for (const id of jobs.keys()) if (!live.has(id)) jobs.delete(id);
  const { from, to, fps, width, height } = job;
  const t: TaskRecord = { id: newId(), kind: RENDER_TASK, createdAt: Date.now(), fileId: newId(), render: { ...o, frames: to - from + 1, fps, width, height } };
  jobs.set(t.id, job);
  return t;
}

/** How long a pixel of a frame took in the last video made here, in ms */
let pixelMs: number | undefined;
/** The same before one was made: on a fast laptop, by the path tracer and by three.js */
const TRACED_MS = 1.5e-3;
const RASTERIZED_MS = 1e-4;

/** A video of a scene the user asks for: its size, its frames, and what the scene's file does not hold */
type AskedVideo = Pick<VideoScene, 'width' | 'height' | 'fps' | 'from' | 'to' | 'environment'>;

/** What a video asked for in the editor comes to in this browser */
export async function videoHere(v: AskedVideo): Promise<{ encodes: boolean; traced: boolean; ms: number }> {
  const { canTrace, h264Of } = await import('../../../lib/sandbox/view-3d.on-use');
  const [h264, traced] = await Promise.all([h264Of(v), canTrace()]);
  return { encodes: !!h264, traced, ms: (v.to - v.from + 1) * v.width * v.height * (pixelMs ?? (traced ? TRACED_MS : RASTERIZED_MS)) };
}

/** Start a video of a scene open in the editor, into a new file beside it. glb: the scene as it is */
export async function startVideo(fileId: string, glb: Blob, v: AskedVideo): Promise<void> {
  const f = catalogFile(fileId);
  if (!f) throw new Error('The scene was deleted');
  const job: VideoScene = { path: 'scene.glb', files: { 'scene.glb': new Uint8Array(await glb.arrayBuffer()) }, ...v, samples: VIDEO_SAMPLES };
  const task = taskOf(job, { out: baseName(f.path).replace(/\.[^.]+$/, '.mp4') });
  await startFromFile({ ...task, from: { fileId: f.id }, ...(isTemporary(f.id) ? { conversationId: f.conversationId } : {}) });
}

/** Where a task's video goes: the working folder of its conversation, or beside the scene it was started from, wherever that is now */
function placeOf(t: TaskRecord, out: string): { meta: Pick<NewBytes, 'conversationId' | 'messageId' | 'folder'>; temporary: boolean } {
  if (t.from) {
    const scene = catalogFile(t.from.fileId);
    return { meta: { conversationId: scene?.conversationId, folder: folderOf(scene?.path ?? '') }, temporary: isTemporary(t.from.fileId) };
  }
  const { conversationId = '', messageId } = t;
  return { meta: { conversationId, messageId, folder: workDirOf(conversationId) + folderOf(out) }, temporary: !!conversations.peek().find((x) => x.id === conversationId)?.temporary };
}

/** Make a task's video and store it in its folder: by its name, numbered where a file has it by then */
export async function runRender(t: TaskRecord, c: TaskContext): Promise<TaskResult> {
  const r = t.render;
  if (!r) throw new Error('A render task without what it renders');
  const file = () => ({ type: 'file' as const, fileId: t.fileId, name: baseName(catalogFile(t.fileId)?.path ?? r.out), mimeType: 'video/mp4' });
  if (catalogFile(t.fileId)) return { task: t, file: file() };
  const job = jobs.get(t.id);
  if (!job) throw new Error('Its scene is no longer kept');
  // The scene's view says how it ended; elsewhere a toast does
  const tell = (key: 'render.made' | 'render.notMade', kind: 'info' | 'error', name: string) => t.from && showToast(text(key, { name }), kind, { shownIn: t.from.fileId });
  try {
    const { sceneVideo } = await import('../../../lib/sandbox/view-3d.on-use');
    const began = Date.now();
    const made = await sceneVideo(
      job,
      (n) => {
        pixelMs = (Date.now() - began) / (n * r.width * r.height);
        c.progress(n / r.frames);
      },
      c.signal
    );
    c.signal.throwIfAborted();
    const task: TaskRecord = made.rasterized === undefined ? t : { ...t, render: { ...r, rasterized: made.rasterized } };
    const { meta, temporary } = placeOf(t, r.out);
    await storeBytes({ id: t.fileId, ...meta, mime: 'video/mp4', origin: { kind: 'made' }, name: baseName(r.out) }, made.video, temporary, made.poster);
    tell('render.made', 'info', file().name);
    return { task, file: file() };
  } catch (e) {
    if (!c.signal.aborted) tell('render.notMade', 'error', baseName(r.out));
    throw e;
  } finally {
    jobs.delete(t.id);
  }
}
