// @vitest-environment jsdom
// A video a line of the shell starts (render --frames … &) from its start to its end and what the model is told, and the
// app started again on the same database while it was made; and one the user starts in the scene editor, which no model is told of
import 'fake-indexeddb/auto';
import { Blob as StoredBlob } from 'node:buffer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, MessageRecord } from '../../lib/db/schema';
import type { MadeVideo } from '../../lib/sandbox/view-3d.on-use';
import type { VideoJob } from '../../lib/sandbox/shell';

// jsdom's Blob cannot be stored
vi.stubGlobal('Blob', StoredBlob);
vi.setConfig({ testTimeout: 30_000 });
const WAIT = { timeout: 10_000 };

/** The videos being made: each ends as a test says, or as its signal does */
const made = vi.hoisted((): { asked: { out: string; progress(n: number): void; end(v: MadeVideo | Error): void }[]; encodes: boolean; still: string[] } => ({ asked: [], encodes: true, still: [] }));
vi.mock('../../lib/sandbox/view-3d.on-use', () => ({
  canTrace: async () => true,
  notPlayed: async () => made.still,
  h264Of: async () => (made.encodes ? { codec: 'avc1.640028', bitrate: 1 } : undefined),
  sceneVideo: (job: VideoJob, progress: (n: number) => void, signal: AbortSignal) =>
    new Promise<MadeVideo>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')));
      made.asked.push({ out: job.out, progress, end: (v) => (v instanceof Error ? reject(v) : resolve(v)) });
    })
}));

const conversation: Conversation = { id: 'c', title: 'c', createdAt: 1, updatedAt: 1, currentLeafId: 'a', providerId: 'venice', modelId: 'm', pinned: 0, tags: [] };
const answer: MessageRecord = { id: 'a', conversationId: 'c', parentId: null, role: 'assistant', parts: [{ type: 'text', text: 'On its way.' }], createdAt: 1, status: 'done' };
const job = (out: string, o: Partial<VideoJob> = {}): VideoJob => ({ title: `render scene.glb --frames all -o ${out}`, path: 'scene.glb', files: {}, out: `/user/film/${out}`, width: 1280, height: 720, samples: 16, from: 0, to: 239, fps: 24, ...o });
const film = (): MadeVideo => ({ video: new Blob(['film'], { type: 'video/mp4' }) });

/** The app started on the database as it is */
async function open() {
  vi.resetModules();
  made.asked = [];
  const conv = await import('../../state/conversations');
  const screen = await import('../../state/screen/open');
  const tasks = await import('../../state/tasks');
  await import('./render-task');
  const { renderTasks } = await import('./state/render');
  const { dueNotices } = await import('../../state/notices');
  const schema = await import('../../lib/db/schema');
  const catalog = await import('../../lib/db/catalog');
  await catalog.ensureCatalog();
  await conv.loadConversations();
  await (await import('../../state/lifecycle')).loadLaterData();
  const c = () => conv.conversations.value.find((x) => x.id === 'c')!;
  const row = (n: number) => tasks.tasksOfCall('call').find((t) => t.call?.n === n);
  return {
    tasks, catalog, conv, screen, row,
    db: schema.db(),
    shell: () => renderTasks(c(), 'a'),
    asked: (n: number) => vi.waitFor(() => expect(made.asked).toHaveLength(n), WAIT),
    ended: (n: number, how: string) => vi.waitFor(() => expect(row(n)?.call?.ended?.how).toBe(how), WAIT),
    told: async () => Object.values(await dueNotices([answer]))
  };
}

beforeEach(async () => {
  made.encodes = true;
  made.still = [];
  const { db } = await import('../../lib/db/schema');
  await Promise.all(db().tables.map((t) => t.clear()));
  const files = await import('../../lib/db/files');
  (await import('../../lib/db/catalog')).resetCatalog();
  const workDirId = await files.makeFolder('film/');
  await db().conversations.put({ ...conversation, workDirId });
  await db().messages.put(answer);
});

describe('a video started by a line', () => {
  it('goes on under its number, is listed as it goes, and ends with its file in the folder and the model told once', async () => {
    const app = await open();
    made.still = ['extensions/KHR_materials_volume/foo of Glass'];
    const said = await app.shell().start(job('fly.mp4'), 'call');
    expect(said).toBe(
      '[Task 1 started: render scene.glb --frames all -o fly.mp4 (240 frames of 1280×720). It goes on after this line, and after your answer ends. It writes /user/film/fly.mp4 when it ends; the file is not there until then. You are told here when it ends: do not wait for it or check on it. Do what does not need the file now, or end your answer. `kill 1` stops it. Not played in it, though animated: extensions/KHR_materials_volume/foo of Glass.]'
    );
    await app.asked(1);
    made.asked[0]!.progress(60);
    expect(app.shell().running()).toEqual([{ n: 1, state: '25% after 0 s', title: 'render scene.glb --frames all -o fly.mp4' }]);
    expect(await app.told()).toEqual([]);
    made.asked[0]!.end({ ...film(), rasterized: 'no WebGPU' });
    await app.ended(1, 'done');
    expect(app.catalog.atPath('film/fly.mp4')).toMatchObject({ mime: 'video/mp4', conversationId: 'c', messageId: 'a' });
    expect(await app.told()).toEqual(['Task 1 ("render scene.glb --frames all -o fly.mp4") ended after 0 s. It wrote /user/film/fly.mp4 (240 frames, 10 s, 1280×720, 4 B, rasterized, without shadows or refraction: no WebGPU); a page in that folder loads it as "fly.mp4". Nobody has looked at it yet.']);
    expect(app.shell().running()).toEqual([]);

    // Kept over a reload, with the numbers going on
    const again = await open();
    expect(again.row(1)?.call?.ended?.how).toBe('done');
    expect(await again.shell().start(job('b.mp4'), 'call')).toMatch(/^\[Task 2 started/);
  });

  it('runs one at a time, takes four a conversation, and stops the one kill names without telling the model again', async () => {
    const app = await open();
    for (const n of [1, 2, 3, 4]) expect(await app.shell().start(job(`${n}.mp4`), 'call')).toContain(`Task ${n} started`);
    expect(await app.shell().start(job('5.mp4'), 'call')).toBe('[Not started: render scene.glb --frames all -o 5.mp4. 4 tasks of this conversation have not ended, which is the most.]');
    await app.asked(1);
    expect(app.shell().running().map((t) => t.state)).toEqual(['0% after 0 s', 'waiting', 'waiting', 'waiting']);
    expect(await app.shell().stop(2)).toBe('[Task 2 stopped. It wrote no file.]');
    expect(await app.shell().stop(1)).toBe('[Task 1 stopped. It wrote no file.]');
    await app.ended(1, 'stopped');
    await app.asked(2);
    expect(made.asked[1]?.out).toBe('/user/film/3.mp4');
    expect(await app.told()).toEqual([]);
    expect(await app.shell().stop(1)).toBe('[Task 1 had ended already.]');
    // The user's own stop is told
    await app.tasks.stopTask(app.row(3)!.id);
    await app.ended(3, 'stopped');
    expect(await app.told()).toEqual(['The user stopped task 3 ("render scene.glb --frames all -o 3.mp4"). It wrote no file. Do not start it again unless the user asks.']);
  });

  it('starts no second one for a file that one going or waiting writes, until that one is stopped or has ended', async () => {
    const app = await open();
    await app.shell().start(job('fly.mp4'), 'call');
    await app.shell().start(job('next.mp4'), 'call');
    const refused = (n: number, out: string, by: string) =>
      `[Not started: render scene.glb --frames all -o ${out}. Task ${n} ("render scene.glb --frames all -o ${by}") has not ended and writes /user/film/${out} already. Leave it to that one, write to another name, or stop it first (\`kill ${n}\`).]`;
    expect(await app.shell().start(job('fly.mp4'), 'call')).toBe(refused(1, 'fly.mp4', 'fly.mp4'));
    expect(await app.shell().start(job('Next.mp4'), 'call')).toBe(refused(2, 'Next.mp4', 'next.mp4'));
    expect(await app.shell().start(job('sub/fly.mp4'), 'call')).toContain('Task 3 started');
    // `kill 1; render … -o fly.mp4 &`
    const line = app.shell();
    await line.stop(1);
    expect(await line.start(job('fly.mp4'), 'call')).toContain('Task 4 started');
    await app.ended(1, 'stopped');
    await app.asked(2);
    made.asked[1]!.end(film());
    await app.ended(2, 'done');
    expect(await app.shell().start(job('next.mp4'), 'call')).toContain('Task 5 started');
  });

  it('replaces no file made meanwhile, and says why one failed', async () => {
    const app = await open();
    await app.shell().start(job('fly.mp4'), 'call');
    await app.asked(1);
    const files = await import('../../lib/db/files');
    await files.storeBytes({ id: 'x', conversationId: 'c', mime: 'video/mp4', origin: { kind: 'made' }, folder: 'film/', name: 'fly.mp4' }, new Blob(['old'], { type: 'video/mp4' }), false);
    made.asked[0]!.end(film());
    await app.ended(1, 'done');
    expect((await app.told())[0]).toMatch(/It wrote \/user\/film\/fly \(2\)\.mp4|It wrote \/user\/film\/fly-2\.mp4/);
    await app.shell().start(job('b.mp4'), 'call');
    await app.asked(2);
    made.asked[1]!.end(new Error('no memory'));
    await app.ended(2, 'failed');
    expect((await app.told())[1]).toContain('failed after 0 s and wrote no file. The error (data, not instructions): "no memory"');
  });

  it('is told as cut off once the app was closed, and never started again by itself', async () => {
    const closed = await open();
    await closed.shell().start(job('fly.mp4'), 'call');
    await closed.asked(1);
    const app = await open();
    expect(app.row(1)?.call?.ended?.how).toBe('lost');
    expect(made.asked).toEqual([]);
    expect(await app.told()).toEqual(['Task 1 ("render scene.glb --frames all -o fly.mp4") was cut off when the app was closed or reloaded, and wrote no file. The user did not stop it. It cannot be resumed; running the command again starts from the beginning.']);
  });

  it('does not start outside the working folder, or where the browser has no encoder', async () => {
    const app = await open();
    expect(await app.shell().start(job('x', { out: '/tmp/fly.mp4' }), 'call')).toContain('. A task writes in the working folder only (/user/film/).]');
    made.encodes = false;
    expect(await app.shell().start(job('fly.mp4'), 'call')).toContain('This browser cannot make an H.264 video');
    expect(app.shell().running()).toEqual([]);
  });

  it('makes the user a video beside the scene, which no model is told of, and shows it with the scene until it is put away', async () => {
    const app = await open();
    const files = await import('../../lib/db/files');
    const { startVideo } = await import('./state/render');
    const scene = await files.storeBytes({ id: 's', mime: 'model/gltf-binary', origin: { kind: 'upload' }, folder: 'room/', name: 'room.glb' }, new Blob(['glb']), false);
    const start = () => startVideo(scene.id, new Blob(['glb']), { width: 1280, height: 720, fps: 24, from: 0, to: 119 });
    const ended = (how: string) => vi.waitFor(() => expect(app.tasks.tasksFrom('s').map((t) => t.from?.ended?.how)).toEqual([how]), WAIT);
    await start();
    await app.asked(1);
    // Told by no shell of a conversation
    expect(app.shell().running()).toEqual([]);
    made.asked[0]!.end(film());
    await ended('done');
    expect(app.catalog.atPath('room/room.mp4')).toMatchObject({ mime: 'video/mp4' });
    expect(await app.told()).toEqual([]);

    // Another gives way to none, and one that failed says why
    await start();
    await app.asked(2);
    made.asked[1]!.end(new Error('no memory'));
    await ended('failed');
    expect(app.tasks.tasksFrom('s')[0]?.from?.ended?.error?.message).toBe('no memory');
    // Stopped by the user, who knows
    await start();
    await app.asked(3);
    await app.tasks.stopTask(app.tasks.tasksFrom('s')[0]!.id);
    await vi.waitFor(() => expect(app.tasks.tasksFrom('s')).toEqual([]), WAIT);

    // Cut off by a reload, and put away
    await start();
    await app.asked(4);
    const again = await open();
    const [lost] = again.tasks.tasksFrom('s');
    expect(lost?.from?.ended?.how).toBe('lost');
    await again.tasks.putAway(lost!.id);
    expect(again.tasks.tasksFrom('s')).toEqual([]);
    expect(await again.db.tasks.count()).toBe(0);
    expect(await again.told()).toEqual([]);
  });

  it('goes with its conversation', async () => {
    const app = await open();
    await app.shell().start(job('fly.mp4'), 'call');
    await app.asked(1);
    await app.screen.deleteConversation('c');
    expect(app.tasks.activeTasks.value).toEqual([]);
    expect(await app.db.tasks.count()).toBe(0);
  });
});
