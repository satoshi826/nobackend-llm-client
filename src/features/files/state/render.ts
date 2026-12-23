// Starting, making and storing the video a line of the shell asks for (render --frames … &), as a task (render-task.ts)
import { storeBytes } from '../../../lib/db/files';
import { catalogFile } from '../../../lib/db/catalog';
import { newId } from '../../../lib/db/repo';
import type { Conversation, TaskRecord } from '../../../lib/db/schema';
import { userPath } from '../../../lib/model-path';
import { baseName, folderOf, isInside, pathKey } from '../../../lib/paths';
import { messageOf } from '../../../lib/parse';
import type { RunningTask, VideoJob } from '../../../lib/sandbox/shell';
import { activeTasks, startForCall, stopTask, taskProgress, type TaskContext, type TaskResult } from '../../../state/tasks';
import { conversations } from '../../../state/conversations';
import { RENDER_TASK } from '../render-task';
import { workDirOf } from './workdir';

/** What each task that has not ended draws, by its id */
const jobs = new Map<string, VideoJob>();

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
  const { h264Of } = await import('../../../lib/sandbox/view-3d.on-use');
  if (!(await h264Of(job))) throw new Error('This browser cannot make an H.264 video of that size: draw the frames as pictures instead, or tell the user');
  const live = new Set(activeTasks.peek().map((t) => t.id));
  for (const id of jobs.keys()) if (!live.has(id)) jobs.delete(id);
  const t: TaskRecord = {
    id: newId(),
    kind: RENDER_TASK,
    conversationId: conv.id,
    messageId,
    createdAt: Date.now(),
    fileId: newId(),
    render: { title: job.title, out: path.slice(dir.length), frames: job.to - job.from + 1, fps: job.fps, width: job.width, height: job.height }
  };
  jobs.set(t.id, job);
  const n = await startForCall(t, callId);
  const still = job.still.length ? ` Not played in it, though animated: ${job.still.join(', ')}.` : '';
  return `[Task ${n} started: ${job.title} (${job.to - job.from + 1} frames of ${job.width}×${job.height}). It goes on after this line, and after your answer ends. It writes ${job.out} when it ends; the file is not there until then. You are told here when it ends: do not wait for it or check on it. Do what does not need the file now, or end your answer. \`kill ${n}\` stops it.${still}]`;
}

/** Make a task's video and store it in the working folder: by its name, numbered where a file has it by then */
export async function runRender(t: TaskRecord, c: TaskContext): Promise<TaskResult> {
  const r = t.render;
  if (!r) throw new Error('A render task without what it renders');
  const file = () => ({ type: 'file' as const, fileId: t.fileId, name: baseName(catalogFile(t.fileId)?.path ?? r.out), mimeType: 'video/mp4' });
  if (catalogFile(t.fileId)) return { task: t, file: file() };
  const job = jobs.get(t.id);
  if (!job) throw new Error('Its scene is no longer kept');
  try {
    const { sceneVideo } = await import('../../../lib/sandbox/view-3d.on-use');
    const made = await sceneVideo(job, (n) => c.progress(n / r.frames), c.signal);
    c.signal.throwIfAborted();
    const task: TaskRecord = made.rasterized === undefined ? t : { ...t, render: { ...r, rasterized: made.rasterized } };
    await storeBytes({ id: t.fileId, conversationId: t.conversationId, messageId: t.messageId, mime: 'video/mp4', origin: { kind: 'made' }, folder: workDirOf(t.conversationId) + folderOf(r.out), name: baseName(r.out) }, made.video, !!conversations.peek().find((x) => x.id === t.conversationId)?.temporary, made.poster);
    return { task, file: file() };
  } finally {
    jobs.delete(t.id);
  }
}
