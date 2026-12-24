import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { placeDatabase } from '../lib/db/place';
import { databaseName, db } from '../lib/db/schema';
import { readStored, writeStored } from '../lib/db/mirror';
import { leaveMarks } from '../lib/db/storage-marks';
import * as repo from '../lib/db/repo';
import * as conversationCopy from '../lib/db/conversation-copy';
import { fakeStorage } from '../test-fakes';
import { tabState } from './tab';
import { checkStoredData, closeLoss, flushStoredData, forgetStoredData, loss, storedDataInfo, surveyStart, watchStoredData } from './mirror';

const { copiedConversations, writeConversationCopy } = conversationCopy;

const start = async () => {
  const survey = await surveyStart();
  await checkStoredData(survey, await placeDatabase(databaseName()));
};

beforeEach(() => vi.stubGlobal('localStorage', fakeStorage()));

describe('the loss history', () => {
  it('records each start, and a loss with what was stored, the run before and the database events; declining the copy keeps it', async () => {
    await start();
    let info = storedDataInfo();
    expect(info.starts).toHaveLength(1);
    expect(info.events.map((e) => [e.kind, e.by])).toEqual([['created', 'check']]);
    expect(info.losses).toEqual([]);

    // Dexie makes the database: noted too
    await db().open();
    expect(storedDataInfo().events.map((e) => [e.kind, e.by])).toEqual([
      ['created', 'check'],
      ['created', 'dexie']
    ]);

    writeStored('marker', { conversations: 20, messages: 300, skills: 2, files: 4, at: 1000 });
    await start();
    info = storedDataInfo();
    expect(info.starts).toHaveLength(2);
    expect(info.losses).toMatchObject([
      { before: { conversations: 20, messages: 300, skills: 2, files: 4 }, markerAt: 1000, lastRun: info.starts[0], build: { version: 'dev', commit: 'dev' }, anew: false }
    ]);
    expect(loss.value).not.toBeNull();

    closeLoss();
    expect(readStored('lost')).toBeNull();
    expect(storedDataInfo().losses).toHaveLength(1);
  });

  it('tells a loss when only part of the database could be moved to its bucket, and logs a move that failed', async () => {
    await db().open();
    await db().conversations.put({ id: 'c1', title: 'Trip', createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'venice', modelId: 'm', pinned: 0, tags: [] });
    writeStored('marker', { conversations: 2, messages: 3, skills: 0, files: 0, at: 1000 });
    await checkStoredData(await surveyStart(), { place: 'default', found: 'kept', failed: 'No room' });
    expect(storedDataInfo().losses).toEqual([]);
    expect(storedDataInfo().events.at(-1)).toMatchObject({ kind: 'moveFailed', message: 'No room' });
    await checkStoredData(await surveyStart(), { place: 'bucket', found: 'partial' });
    expect(storedDataInfo().losses).toHaveLength(1);
    await db().conversations.clear();
    loss.value = null;
  });

  it('drops the loss an older build told of its emptied place, but not one whose conversations are still only in the copy', async () => {
    const chat = (id: string) => ({ id, title: id, createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'venice', modelId: 'm', pinned: 0 as const, tags: [] });
    await db().open();
    await db().conversations.bulkPut([chat('c1'), chat('c2')]);
    await writeConversationCopy(new Set(['c1', 'c2']));
    const lost = { at: 1, before: { conversations: 2, messages: 0, skills: 0, files: 0 }, copy: null, conversations: 2 };
    writeStored('lost', lost);
    await checkStoredData(await surveyStart(), { place: 'default', found: 'kept' });
    expect(loss.value).not.toBeNull();
    // As many as before, but others: written since
    await db().conversations.delete('c2');
    await db().conversations.put(chat('c3'));
    await checkStoredData(await surveyStart(), { place: 'bucket', found: 'kept' });
    expect(loss.value).not.toBeNull();
    await db().conversations.put(chat('c2'));
    await checkStoredData(await surveyStart(), { place: 'bucket', found: 'kept' });
    expect([loss.value, readStored('lost')]).toEqual([null, null]);
    await db().conversations.clear();
  });

  it('keeps the newest starts only', async () => {
    for (let i = 0; i < 12; i++) await start();
    expect(storedDataInfo().starts).toHaveLength(10);
  });

  it('tells which storage was gone and the browser of both starts, once marks were left', async () => {
    const caches = new Map<string, unknown>();
    const files = new Set<string>();
    vi.stubGlobal('location', new URL('https://app.example/'));
    vi.stubGlobal('caches', {
      has: async (n: string) => caches.has(n),
      match: async (_: string, o: { cacheName: string }) => caches.get(o.cacheName),
      open: async (n: string) => ({ put: async (_: string, r: Response) => void caches.set(n, r) })
    });
    let worker: object | undefined = {};
    let version = '158.0.1.1';
    vi.stubGlobal('navigator', {
      serviceWorker: { controller: null, getRegistration: async () => worker },
      storage: {
        persisted: async () => true,
        estimate: async () => ({ usage: 5, quota: 100 }),
        getDirectory: async () => ({
          getFileHandle: async (n: string, o?: { create: boolean }) => {
            if (o?.create) files.add(n);
            if (!files.has(n)) throw new DOMException('none', 'NotFoundError');
          }
        })
      },
      userAgentData: { getHighEntropyValues: async () => ({ fullVersionList: [{ brand: 'Not A Brand', version: '8' }, { brand: 'Google Chrome', version }], platform: 'Android', platformVersion: '13.0.0' }) }
    });
    await start();
    await db().open();
    // The first start finds none, and says nothing of it
    expect(storedDataInfo().starts.at(-1)).toMatchObject({ gone: [], browser: 'Google Chrome 158.0.1.1, Android 13.0.0', notKept: false, usage: 5, quota: 100 });
    await leaveMarks();
    await start();
    expect(storedDataInfo().starts.at(-1)?.gone).toEqual([]);

    // The Service Worker's registration and the caches go; the files stay; the browser was updated
    worker = undefined;
    caches.clear();
    version = '158.0.2.2';
    writeStored('marker', { conversations: 1, messages: 2, skills: 0, files: 0, at: 1000 });
    await start();
    const info = storedDataInfo();
    expect(info.starts.at(-1)?.gone).toEqual(['caches', 'worker']);
    expect(info.losses.at(-1)).toMatchObject({ gone: ['caches', 'worker'], kept: ['indexedDB', 'opfs'], browser: 'Google Chrome 158.0.2.2, Android 13.0.0', lastRun: { browser: 'Google Chrome 158.0.1.1, Android 13.0.0' } });
    vi.unstubAllGlobals();
  });
});

describe('writing the copy of conversations', () => {
  it('waits for the end of an answer, takes a deleted one out at once, and leaves nothing once all data is deleted', async () => {
    vi.stubGlobal('document', { visibilityState: 'visible' });
    vi.stubGlobal('addEventListener', () => undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const copied = () => copiedConversations().ids;
    tabState.value = 'active';
    loss.value = null;
    watchStoredData();
    const conversation = { id: 'c1', title: 'Trip', createdAt: 1, updatedAt: 1, currentLeafId: 'm1', providerId: 'venice', modelId: 'm', pinned: 0 as const, tags: [] };
    const answer = { id: 'm1', conversationId: 'c1', parentId: null, createdAt: 1, role: 'assistant' as const, parts: [{ type: 'text' as const, text: 'Day 1' }] };
    await repo.putConversation(conversation);
    await repo.putMessage({ ...answer, status: 'streaming' });
    vi.advanceTimersByTime(2000);
    // The write that went by it is over once the marker is written
    await vi.waitFor(() => expect(readStored('marker')).toMatchObject({ messages: 1 }), { interval: 1 });
    expect(copied()).toEqual([]);
    // Kept for the next start meanwhile
    expect(readStored('conversationCopyPending')).toEqual(['c1']);
    await repo.putMessage({ ...answer, status: 'done' });
    await flushStoredData();
    expect(copied()).toEqual(['c1']);
    expect(readStored('conversationCopyPending')).toBeNull();

    await repo.putMessage({ ...answer, status: 'streaming' });
    await db().conversations.delete('c1');
    vi.advanceTimersByTime(2000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(copied()).toEqual([]));

    await repo.putConversation(conversation);
    void flushStoredData();
    await forgetStoredData();
    expect(copied()).toEqual([]);
    expect(readStored('marker')).toBeNull();
  });

  it('keeps the conversation it is writing for the next start until it is written, also when another changes meanwhile', async () => {
    vi.stubGlobal('document', { visibilityState: 'visible' });
    vi.stubGlobal('addEventListener', () => undefined);
    vi.resetModules();
    const copy = await import('../lib/db/conversation-copy');
    const mirror = await import('./mirror');
    const again = await import('../lib/db/repo');
    (await import('./tab')).tabState.value = 'active';
    mirror.watchStoredData();
    const conversation = { title: 'Trip', createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'venice', modelId: 'm', pinned: 0 as const, tags: [] };
    let during: unknown;
    vi.spyOn(copy, 'writeConversationCopy').mockImplementationOnce(async (changed) => {
      expect([...changed]).toEqual(['c1']);
      await again.putConversation({ ...conversation, id: 'c2' });
      during = readStored('conversationCopyPending');
    });
    await again.putConversation({ ...conversation, id: 'c1' });
    await mirror.flushStoredData();
    // A reload at that moment finds both
    expect(during).toEqual(['c1', 'c2']);
    expect(readStored('conversationCopyPending')).toEqual(['c2']);
    await mirror.forgetStoredData();
  });
});
