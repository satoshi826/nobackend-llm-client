// @vitest-environment jsdom
// A video's task from its start to its end, the app closed at each step of it: each `open` is the app started again on
// the same database, with whatever the one before it was doing left hanging
import 'fake-indexeddb/auto';
import { Blob as StoredBlob } from 'node:buffer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, MessageRecord } from '../../../lib/db/schema';
import type { VideoDone, VideoWaiting } from './providers/types';
import type { VideoJob, VideoResult } from '../records';

// jsdom's Blob cannot be stored
vi.stubGlobal('Blob', StoredBlob);
/** The app's code is loaded anew each time it is opened */
const WAIT = { timeout: 15_000 };
vi.setConfig({ testTimeout: 30_000 });

const never = () => new Promise<never>(() => {});
const mp4 = () => new Blob(['film'], { type: 'video/mp4' });

/** The provider: what it was asked for, and how it answers */
const provider = vi.hoisted((): { asked: string[]; quote(): Promise<number | undefined>; start(): Promise<VideoJob | VideoDone>; check(): Promise<VideoDone | VideoWaiting> } => ({
  asked: [],
  quote: async () => 0.2,
  start: async () => ({ id: 'job-1' }),
  check: async () => ({})
}));
vi.mock('./providers/venice', () => ({
  veniceVideoProvider: {
    params: {},
    listModels: async () => [{ providerId: 'venice', id: 'm', name: 'M', privacy: 'private', input: 'text', durations: [5], resolutions: [], aspects: [], audio: 'none' }],
    quoteIsPrice: true,
    pollSeconds: 0.01,
    quote: () => (provider.asked.push('quote'), provider.quote()),
    start: () => (provider.asked.push('start'), provider.start()),
    check: () => (provider.asked.push('check'), provider.check()),
    privacyLabel: () => ({ tone: 'green', label: '', title: '' })
  }
}));
/** A frame of the video, taken as it is stored */
const poster = vi.hoisted(() => ({ of: async () => ({ poster: null, width: 160, height: 90 }) }));
vi.mock('./poster', () => ({ posterOf: () => poster.of() }));
/** As the page goes in Safari: what it loads breaks, a Blob's own bytes too, and it runs on until the server answers */
const leaving = () => vi.spyOn(Blob.prototype, 'arrayBuffer').mockRejectedValue(new DOMException('The I/O read operation failed.', 'NotReadableError'));

const conversation: Conversation = { id: 'c', title: 'c', createdAt: 1, updatedAt: 1, currentLeafId: 'q', providerId: 'venice', modelId: 'm', pinned: 0, tags: [] };
const question: MessageRecord = { id: 'q', conversationId: 'c', parentId: null, role: 'user', parts: [{ type: 'text', text: 'the sea' }], createdAt: 1, status: 'done', videoRequest: { providerId: 'venice', model: 'm', prompt: 'the sea', duration: 5 } };

/** The app started on the database as it is (locked: with no key that can be used) */
async function open({ locked = false, whileLoading }: { locked?: boolean; whileLoading?(app: { repo: typeof import('../../../lib/db/repo'); conv: typeof import('../../../state/conversations') }): Promise<unknown> } = {}) {
  vi.resetModules();
  const { keyInfos } = await import('../../../state/keys');
  const { settings, DEFAULT_SETTINGS } = await import('../../../state/settings');
  settings.value = { ...DEFAULT_SETTINGS, enabledProviders: ['venice'] };
  const key = { venice: { present: true } };
  keyInfos.value = locked ? {} : key;
  const repo = await import('../../../lib/db/repo');
  const schema = await import('../../../lib/db/schema');
  const files = await import('../../../lib/db/files');
  const conv = await import('../../../state/conversations');
  const screen = await import('../../../state/screen/open');
  const tasks = await import('../../../state/tasks');
  await import('../state');
  const video = await import('./state');
  await conv.loadConversations();
  if (whileLoading) {
    const { listTasks } = repo;
    vi.spyOn(repo, 'listTasks').mockImplementationOnce(async () => {
      const read = await listTasks();
      await whileLoading({ repo, conv });
      return read;
    });
  }
  await (await import('../../../state/lifecycle')).loadLaterData();
  const cards = async () => (await repo.listMessages('c')).filter((m) => m.role === 'assistant').sort((a, b) => a.createdAt - b.createdAt);
  return {
    repo, files, conv, screen, tasks, video, cards,
    db: schema.db(),
    unlock: () => (keyInfos.value = key),
    start: async () => {
      await screen.openConversation('c');
      await video.startVideo('c', 'q');
    },
    card: async () => (await cards()).at(-1)!,
    ended: (how: string) => vi.waitFor(async () => expect((await cards()).at(-1)?.task?.ended?.how).toBe(how), WAIT),
    asked: (what: string) => vi.waitFor(() => expect(provider.asked).toContain(what), WAIT)
  };
}

beforeEach(async () => {
  vi.restoreAllMocks();
  Object.assign(provider, { asked: [], quote: async () => 0.2, start: async () => ({ id: 'job-1' }), check: async () => ({ video: mp4() }) });
  const { db } = await import('../../../lib/db/schema');
  await Promise.all(db().tables.map((t) => t.clear()));
  await db().conversations.put(conversation);
  await db().messages.put(question);
});

describe('a video task', () => {
  it('ends with its file, its cost and its card, and leaves no row', async () => {
    const app = await open();
    await app.start();
    await app.ended('done');
    const card = await app.card();
    expect(card).toMatchObject({ status: 'done', task: { n: 1 }, video: { params: { prompt: 'the sea' }, costUsd: 0.2 }, parts: [{ type: 'file', mimeType: 'video/mp4', width: 160 }] });
    expect(card.video?.job).toBeUndefined();
    expect(await app.db.tasks.count()).toBe(0);
    expect((await app.db.usage.toArray()).map((u) => [u.id, u.costUsd])).toEqual([[card.task!.id, 0.2]]);
    expect(app.conv.conversations.value[0]?.currentLeafId).toBe(card.id);
  });

  it('leaves the conversation free to write in while it runs', async () => {
    provider.check = async () => ({ progress: 0.5 });
    const app = await open();
    await app.start();
    await vi.waitFor(() => expect([...app.tasks.taskProgress.value.values()]).toEqual([0.5]), WAIT);
    expect((await import('../../../state/runs')).runs.value.size).toBe(0);
  });

  it('closed before the provider was asked: it is asked for once the app is open again', async () => {
    provider.quote = never;
    const app = await open();
    await app.start();
    await app.asked('quote');
    provider.quote = async () => 0.2;
    const again = await open();
    await again.ended('done');
    expect(provider.asked.filter((x) => x === 'start')).toHaveLength(1);
  });

  it('closed between asking and its job: lost, said to be asked for, and not asked for again', async () => {
    provider.start = never;
    const app = await open();
    await app.start();
    await app.asked('start');
    const again = await open();
    await again.ended('lost');
    expect(await again.card()).toMatchObject({ video: { sent: true }, parts: [] });
    expect(await again.db.tasks.count()).toBe(0);
    expect(provider.asked.filter((x) => x === 'start')).toHaveLength(1);
  });

  it('closed while the job runs: it is waited for again', async () => {
    provider.check = never;
    const app = await open();
    await app.start();
    await app.asked('check');
    provider.check = async () => ({ video: mp4() });
    const again = await open();
    await again.ended('done');
    expect(provider.asked.filter((x) => x === 'start')).toHaveLength(1);
  });

  it('does not go on when its conversation is deleted while the tasks are read', async () => {
    provider.check = never;
    const app = await open();
    await app.start();
    await app.asked('check');
    provider.asked = [];
    const again = await open({ whileLoading: ({ conv }) => conv.removeConversation('c') });
    expect(again.tasks.activeTasks.value).toEqual([]);
    expect(provider.asked).toEqual([]);
  });

  it('closed once its file is stored: done, with nothing asked and its cost counted once', async () => {
    provider.check = never;
    const app = await open();
    await app.start();
    await app.asked('check');
    const [row] = await app.db.tasks.toArray();
    await app.files.storeBytes({ id: row!.fileId, conversationId: 'c', messageId: row!.messageId, mime: 'video/mp4', origin: { kind: 'made' } }, mp4(), false);
    await app.db.usage.put({ id: row!.id, at: 1, providerId: 'venice', model: 'm', kind: 'video', inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0, costUsd: 0.2 });
    provider.asked = [];
    const again = await open();
    await again.ended('done');
    expect((await again.card()).parts).toMatchObject([{ type: 'file', fileId: row!.fileId }]);
    expect(provider.asked).toEqual([]);
    expect(await again.db.usage.count()).toBe(1);
  });

  it('waits for its key after a reload', async () => {
    provider.check = never;
    const app = await open();
    await app.start();
    await app.asked('check');
    provider.check = async () => ({ video: mp4() });
    const again = await open({ locked: true });
    expect(again.tasks.activeTasks.value).toHaveLength(1);
    expect((await again.card()).task?.ended).toBeUndefined();
    again.unlock();
    await again.ended('done');
  });

  it('stopped while its job runs: it is waited for again under its number', async () => {
    provider.check = async () => ({});
    const app = await open();
    await app.start();
    await app.asked('check');
    await app.tasks.stopTask(app.tasks.activeTasks.value[0]!.id);
    await app.ended('stopped');
    const card = await app.card();
    expect(card.video?.job).toEqual({ id: 'job-1' });
    provider.check = async () => ({ video: mp4() });
    await app.video.waitAgain(card.id);
    await app.ended('done');
    expect((await app.card()).task).toMatchObject({ id: card.task!.id, n: 1 });
  });

  it('failed by the provider: its card says why, with nothing to wait for', async () => {
    const app = await open();
    const { ProviderFailure } = await import('../../../lib/providers/errors');
    provider.check = async () => {
      throw new ProviderFailure({ kind: 'content-policy', message: 'refused', status: 422 });
    };
    await app.start();
    await app.ended('failed');
    expect((await app.card()).task?.ended?.error).toMatchObject({ kind: 'content-policy', message: 'refused' });
    expect((await app.card()).video?.job).toBeUndefined();
  });

  it('cut off as it was asked for, by the page going: not failed while the page still runs, and failed if it stays', async () => {
    const app = await open();
    const { ProviderFailure } = await import('../../../lib/providers/errors');
    const reads = leaving();
    provider.start = async () => {
      throw new ProviderFailure({ kind: 'network-or-cors', message: 'gone' });
    };
    await app.start();
    await app.asked('start');
    await new Promise((r) => setTimeout(r, 2500));
    expect((await app.card()).task?.ended).toBeUndefined();
    expect(await app.db.tasks.count()).toBe(1);
    reads.mockRestore();
    await app.ended('failed');
    expect((await app.card()).video).toMatchObject({ sent: true });
  });

  it('cut off as its video was being stored, by the page going: not failed while the page still runs, its job kept to go on from', async () => {
    const app = await open();
    const reads = leaving();
    const stored = vi.spyOn(poster, 'of').mockRejectedValue(new TypeError('Importing a module script failed.'));
    await app.start();
    await vi.waitFor(() => expect(stored).toHaveBeenCalled(), WAIT);
    await new Promise((r) => setTimeout(r, 2500));
    expect((await app.card()).task?.ended).toBeUndefined();
    expect((await app.db.tasks.toArray())[0]?.video?.job).toEqual({ id: 'job-1' });
    stored.mockRestore();
    reads.mockRestore();
    await app.ended('failed');
  });

  it('made again while the first is made: a second one beside it, with its own number', async () => {
    provider.check = async () => ({});
    const app = await open();
    await app.start();
    await app.start();
    expect((await app.cards()).map((m) => [m.parentId, m.task?.n])).toEqual([['q', 1], ['q', 2]]);
    expect(app.tasks.activeTasks.value).toHaveLength(2);
    provider.check = async () => ({ video: mp4() });
    await app.ended('done');
  });

  it('goes with its conversation, and writes nothing after it', async () => {
    const late: ((d: VideoDone) => void)[] = [];
    provider.check = () => new Promise((r) => late.push(r));
    const app = await open();
    await app.start();
    await app.asked('check');
    await app.screen.deleteConversation('c');
    late[0]?.({ video: mp4() });
    await new Promise((r) => setTimeout(r, 50));
    expect(await Promise.all([app.db.tasks.count(), app.db.messages.count(), app.db.nodes.count(), app.db.usage.count()])).toEqual([0, 0, 0, 0]);
  });

  it('goes on in the tab that takes the data over, and the one it left writes nothing more', async () => {
    const late: ((d: VideoDone) => void)[] = [];
    provider.check = () => new Promise((r) => late.push(r));
    const first = await open();
    await first.start();
    await first.asked('check');
    first.tasks.dropTasks();
    expect(first.tasks.activeTasks.value).toEqual([]);
    late[0]?.({ video: mp4() });
    await new Promise((r) => setTimeout(r, 50));
    expect(await Promise.all([first.db.tasks.count(), first.db.usage.count()])).toEqual([1, 0]);
    provider.check = async () => ({ video: mp4() });
    const second = await open();
    await second.ended('done');
    expect(await second.db.usage.count()).toBe(1);
  });

  it("a temporary chat's is kept in memory only", async () => {
    const app = await open();
    await app.repo.putConversation({ ...conversation, id: 't', temporary: true, currentLeafId: 'tq' });
    await app.repo.putMessage({ ...question, id: 'tq', conversationId: 't' });
    await app.conv.loadConversations();
    await app.screen.openConversation('t');
    await app.video.startVideo('t', 'tq');
    expect(await app.db.tasks.count()).toBe(0);
    await vi.waitFor(() => expect(app.screen.messages.value.at(-1)?.task?.ended?.how).toBe('done'), WAIT);
    expect(await Promise.all([app.db.messages.where('conversationId').equals('t').count(), app.db.usage.count(), app.db.nodes.count()])).toEqual([0, 0, 0]);
  });

  it('takes over a video waited for before videos were tasks', async () => {
    const { db } = await import('../../../lib/db/schema');
    const video: VideoResult = { params: question.videoRequest!, job: { id: 'old' }, costUsd: 0.3 };
    await db().messages.put({ id: 'a', conversationId: 'c', parentId: 'q', role: 'assistant', parts: [], createdAt: 2, status: 'streaming', video });
    await db().settings.put({ key: 'video:pending', value: [{ convId: 'c', messageId: 'a' }] });
    const app = await open();
    await app.ended('done');
    expect(await app.card()).toMatchObject({ id: 'a', status: 'done', task: { n: 1 }, video: { costUsd: 0.3 } });
    expect(provider.asked).toEqual(['check']);
    expect((await app.db.settings.get('video:pending'))?.value).toEqual([]);
  });
});
