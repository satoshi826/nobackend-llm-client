import 'fake-indexeddb/auto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fake } from '../../test-fakes';
import type { Conversation } from '../../lib/db/schema';

/** What the browser gives the module, stood in for: a touch-first screen, an audio element, the media session */
const browser = vi.hoisted(() => {
  const played: { paused: boolean; loop: boolean; src: string }[] = [];
  class FakeAudio {
    paused = true;
    loop = false;
    src: string;
    constructor(src: string) {
      this.src = src;
      played.push(this);
    }
    play() {
      this.paused = false;
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
  }
  const session: { metadata: { title: string; artist: string } | null; playbackState: string } = { metadata: null, playbackState: 'none' };
  return { played, FakeAudio, session, coarse: true };
});
vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(pointer: coarse)' && browser.coarse }));
vi.stubGlobal('Audio', browser.FakeAudio);
vi.stubGlobal('MediaMetadata', class {
  constructor(o: { title: string; artist: string }) {
    Object.assign(this, o);
  }
});
vi.stubGlobal('navigator', { mediaSession: browser.session });
URL.createObjectURL = () => 'blob:quiet';

const { keepAliveOffered, keepAliveWhileRunning, quietWav } = await import('./keep-alive');
const { beginRun, endRun, runs } = await import('../runs');
const { settings } = await import('../settings');
const { conversations } = await import('../conversations');
const { currentId, startNewChat } = await import('./open');
const { pendingApprovals } = await import('../approvals');
const { setLang } = await import('../../lib/i18n');

const audio = () => browser.played[0];
const playing = () => !!audio() && !audio()!.paused;

beforeAll(() => {
  setLang('en');
  keepAliveWhileRunning();
  conversations.value = [fake<Conversation>({ id: 'a', title: 'Trip plan' }), fake<Conversation>({ id: 'b', title: 'Recipes' })];
});

afterEach(() => {
  for (const id of runs.value.keys()) endRun(id);
  settings.value = { ...settings.value, keepAnswering: false };
  pendingApprovals.value = {};
  startNewChat();
});

describe('keeping the app alive while an answer runs', () => {
  it('is offered on a touch-first screen of the web build', () => {
    expect(keepAliveOffered).toBe(true);
  });

  it('plays nothing while the setting is off (the default)', () => {
    beginRun('a');
    expect(playing()).toBe(false);
    expect(browser.session.metadata).toBeNull();
  });

  it('plays a looping sound while a run goes on, saying in the media session what the app is doing, and stops when it ends', () => {
    settings.value = { ...settings.value, keepAnswering: true };
    beginRun('a');
    expect(playing()).toBe(true);
    expect(audio()).toMatchObject({ loop: true, src: 'blob:quiet' });
    expect(browser.session).toEqual({ metadata: { title: 'Writing an answer…', artist: 'Trip plan' }, playbackState: 'playing' });
    // Another run, and the open conversation's: one sound, naming the open one
    beginRun('b');
    currentId.value = 'b';
    expect(browser.played).toHaveLength(1);
    expect(browser.session.metadata?.artist).toBe('Recipes');
    endRun('a');
    expect(playing()).toBe(true);
    endRun('b');
    expect(playing()).toBe(false);
    expect(browser.session).toEqual({ metadata: null, playbackState: 'none' });
  });

  it("leaves a temporary chat's title out, as its notifications do", () => {
    settings.value = { ...settings.value, keepAnswering: true };
    conversations.value = [...conversations.value, fake<Conversation>({ id: 'secret', title: 'My diagnosis', temporary: true })];
    beginRun('secret');
    expect(browser.session.metadata).toEqual({ title: 'Writing an answer…', artist: '' });
  });

  it('stops while every run waits for the approval of the user, and when the setting is turned off', () => {
    settings.value = { ...settings.value, keepAnswering: true };
    beginRun('a');
    pendingApprovals.value = { call1: { conversationId: 'a', messageId: 'm', toolName: 'web_search', canAlwaysAllow: true } };
    expect(playing()).toBe(false);
    pendingApprovals.value = {};
    expect(playing()).toBe(true);
    settings.value = { ...settings.value, keepAnswering: false };
    expect(playing()).toBe(false);
  });

  it('is not offered where the main pointer is a mouse: a desktop browser keeps a tab in the background running', async () => {
    browser.coarse = false;
    vi.resetModules();
    const again = await import('./keep-alive');
    expect(again.keepAliveOffered).toBe(false);
    browser.coarse = true;
  });

  it('plays a quiet tone of whole periods, long enough to be shown as media', async () => {
    const wav = new DataView(await quietWav().arrayBuffer());
    const text = (at: number, n: number) => String.fromCharCode(...new Uint8Array(wav.buffer, at, n));
    expect([text(0, 4), text(8, 8), text(36, 4)]).toEqual(['RIFF', 'WAVEfmt ', 'data']);
    const rate = wav.getUint32(24, true);
    const samples = Array.from({ length: wav.getUint32(40, true) / 2 }, (_, i) => wav.getInt16(44 + i * 2, true));
    expect(samples.length / rate).toBeGreaterThanOrEqual(5);
    expect(Math.max(...samples)).toBe(64);
    // The sample after the last is the first: it loops without a click
    expect(Math.round(64 * Math.sin((2 * Math.PI * 20 * samples.length) / rate))).toBe(samples[0]);
  });
});
