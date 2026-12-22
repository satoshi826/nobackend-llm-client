import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { EXPORT_FORMAT, exportBackup, importBackup, validate } from '../../lib/db/export';
import { registerMessageCleaner } from '../../lib/db/message-cleaners';
import { resetCatalog } from '../../lib/db/catalog';
import { db, type MessageRecord } from '../../lib/db/schema';
import * as repo from '../../lib/db/repo';
import { cleanMediaFields } from './backup';
import { containingObject } from '../../test-fakes';

registerMessageCleaner(cleanMediaFields);

const conv = (extra: object = {}) => ({ id: 'c', title: 't', createdAt: 1, updatedAt: 2, ...extra });
const msg = (extra: object = {}) => ({ id: 'm', conversationId: 'c', role: 'user', parts: [{ type: 'text', text: 'hi' }], ...extra });
const file = (extra: object = {}) => ({ format: EXPORT_FORMAT, version: 1, conversations: [conv()], messages: [msg()], prompts: [], ...extra });
/** An object with at least o's fields, as an expectation's field (vitest types its matchers as any) */
const imported = (m: object) => validate(file({ messages: [msg(m)] })).messages[0]!;

describe('image and video fields of a backup', () => {
  it('keeps the costs and notes of image answers', () => {
    const params = { op: 'generate', providerId: 'v', qualityTags: { text: 'best quality', at: 'start' } };
    const a = imported({ role: 'assistant', image: { params, costUsd: 0.04, costEstimated: true, enhancedPrompt: 'A temple, dusk', suggestion: { prompt: 'x' } } });
    expect(a.image).toEqual({ params: containingObject({ qualityTags: { text: 'best quality', at: 'start' } }), costUsd: 0.04, costEstimated: true, enhancedPrompt: 'A temple, dusk' });
  });

  it('brings in no task: its answer keeps what was made and its cost', () => {
    const a = imported({ role: 'assistant', video: { params: { providerId: 'v', model: 'm', prompt: 'p', duration: 5 }, job: { id: 'j' }, sent: true, costUsd: 0.2 }, task: { id: 't', kind: 'video', n: 1 } });
    expect(a.task).toBeUndefined();
    expect(a.video).toEqual({ params: containingObject({ prompt: 'p' }), costUsd: 0.2 });
  });

  it('cleans image requests: clamps variants and falls back to safe values', () => {
    const m = imported({ imageRequest: { op: 'generate', providerId: 'venice', variants: 9, format: 'gif', safeMode: undefined, scale: 3, seed: 'x', prompt: 4 } });
    expect(m.imageRequest).toMatchObject({ op: 'generate', providerId: 'venice', model: '', prompt: '', variants: 4, format: 'webp', safeMode: true, scale: undefined, seed: undefined });
    expect(imported({ imageRequest: { op: 'generate', providerId: 'v', variants: 0 } }).imageRequest!.variants).toBe(1);
    expect(imported({ imageRequest: { op: 'hack', providerId: 'v' } }).imageRequest).toBeUndefined();
    // Reference images: file ids with a known role, at most 16; strengths kept in their range
    const refs = [{ fileId: 'a', role: 'content' }, { fileId: 'b', role: 'mask' }, { fileId: 3, role: 'style' }, ...Array.from({ length: 20 }, (_, i) => ({ fileId: `s${i}`, role: 'style' }))];
    const withRefs = imported({ imageRequest: { op: 'generate', providerId: 'v', references: refs, strength: 4, styleStrength: 0 } }).imageRequest!;
    expect(withRefs.references).toHaveLength(16);
    expect(withRefs.references![0]).toEqual({ fileId: 'a', role: 'content' });
    expect(withRefs.references![1]).toEqual({ fileId: 's0', role: 'style' });
    expect([withRefs.strength, withRefs.styleStrength]).toEqual([1, 0.1]);
    // A model's own settings: the known ones of their type, compression in its range
    const extra = (x: unknown) => imported({ imageRequest: { op: 'generate', providerId: 'v', extra: x } }).imageRequest!.extra;
    expect(extra({ steps: 30, guidance: 'x', quality: 'high', compression: 140, promptRewrite: false, script: 'x' })).toEqual({ steps: 30, quality: 'high', compression: 100, promptRewrite: false });
    expect(extra({ steps: 'x' })).toBeUndefined();
    expect(imported({ image: { params: { op: 'nope' } } }).image).toBeUndefined();
  });

  it('cleans video requests and keeps a finished video answer without its job', () => {
    expect(imported({ videoRequest: { providerId: 'v', model: 'wan', duration: '5', audio: 'yes', startFileId: 3, prompt: 1 } }).videoRequest).toEqual({
      providerId: 'v',
      model: 'wan',
      prompt: '',
      duration: 5,
      resolution: undefined,
      aspectRatio: undefined,
      audio: undefined,
      startFileId: undefined
    });
    expect(imported({ videoRequest: { providerId: 'v', model: 'wan', duration: 0 } }).videoRequest).toBeUndefined();
    const params = { providerId: 'v', model: 'wan', prompt: 'leaves', duration: 5 };
    expect(imported({ role: 'assistant', video: { params, job: { id: 'j' }, costUsd: -1, costEstimated: 1, suggestedModel: 'x' } }).video).toEqual({
      params: containingObject(params),
      costUsd: undefined,
      costEstimated: true
    });
    expect(imported({ video: { params: { model: 'wan' } } }).video).toBeUndefined();
  });

  it('come back whole from a backup the app made', async () => {
    await Promise.all(db().tables.map((t) => t.clear()));
    resetCatalog();
    const base = { conversationId: 'c1', status: 'done' as const, createdAt: 1 };
    const imageRequest = {
      op: 'generate' as const,
      providerId: 'venice',
      model: 'flux',
      prompt: 'A temple at dusk',
      size: '1024x1024',
      variants: 2,
      seed: 42,
      safeMode: false,
      format: 'png' as const,
      references: [{ fileId: 'map-1', role: 'content' as const }],
      strength: 0.6,
      extra: { steps: 30, promptRewrite: false }
    };
    const videoRequest = { providerId: 'venice', model: 'wan', prompt: 'Leaves falling', duration: 5, resolution: '720p', audio: true, startFileId: 'img-1' };
    const messages: MessageRecord[] = [
      { ...base, id: 'u1', parentId: null, role: 'user', parts: [{ type: 'text', text: 'A temple at dusk' }], imageRequest },
      { ...base, id: 'a1', parentId: 'u1', role: 'assistant', parts: [], image: { params: imageRequest, seed: 42, enhancedPrompt: 'A temple, dusk', costUsd: 0.04, costEstimated: true } },
      { ...base, id: 'u2', parentId: 'a1', role: 'user', parts: [{ type: 'text', text: 'Leaves falling' }], videoRequest },
      { ...base, id: 'a2', parentId: 'u2', role: 'assistant', parts: [], video: { params: videoRequest, costUsd: 0.25 } }
    ];
    await db().conversations.put({ ...conv(), id: 'c1', currentLeafId: 'a2', providerId: 'p', modelId: 'm', pinned: 0, tags: [] });
    await db().messages.bulkPut(messages);
    const backup = await exportBackup();
    await Promise.all(db().tables.map((t) => t.clear()));
    resetCatalog();
    expect(await importBackup(backup)).toMatchObject({ conversations: 1, messages: 4 });
    const byId = new Map((await repo.listMessages('c1')).map((m) => [m.id, m]));
    for (const m of messages) {
      const { imageRequest, image, videoRequest, video } = byId.get(m.id)!;
      expect({ imageRequest, image, videoRequest, video }).toEqual({ imageRequest: m.imageRequest, image: m.image, videoRequest: m.videoRequest, video: m.video });
    }
  });
});
