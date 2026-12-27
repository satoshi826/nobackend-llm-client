// Settings → Chat "Keep answering in the background" (off by default): while an answer or a task runs, near-silent audio plays,
// so a phone's browser treats the app as playing media and does not pause it, and the media session it shows (the
// notification shade, the lock screen) says what the app is doing
import { computed, effect } from '@preact/signals';
import { platform } from '#platform';
import { runs } from '../runs';
import { pendingApprovals } from '../approvals';
import { pendingQuestions } from '../questions';
import { activeTasks } from '../tasks';
import { settings } from '../settings';
import { conversations } from '../conversations';
import { currentId } from './open';
import { t } from '../messages';

/**
 * Where it can help: a browser on a touch-first device (a phone, a tablet). A desktop browser keeps a tab in the
 * background running, and the desktop app is not paused
 */
export const keepAliveOffered = platform.pausedInBackground && typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;

/**
 * What the media session shows while the audio plays: the title of the conversation answered (the open one when it
 * runs), a temporary chat's left out. Null while nothing needs the app kept alive: no run, or every run waiting for the
 * user's approval or answer (one at a time each), which sends nothing meanwhile; and no task
 */
const playing = computed((): { what: string; title: string } | null => {
  if (!keepAliveOffered || !settings.value.keepAnswering) return null;
  const running = [...runs.value.keys()];
  const titleOf = (id: string | undefined) => conversations.value.find((c) => c.id === id && !c.temporary)?.title ?? '';
  if (running.length <= Object.keys(pendingApprovals.value).length + Object.keys(pendingQuestions.value).length) {
    const task = activeTasks.value.find((x) => x.startedAt !== undefined);
    return task ? { what: t('keepAlive.task'), title: titleOf(task.conversationId) } : null;
  }
  const id = currentId.value && running.includes(currentId.value) ? currentId.value : running[0];
  return { what: t('keepAlive.writing'), title: titleOf(id) };
});

/**
 * 6 s of a 20 Hz tone at -54 dBFS, as WAV (8 kHz, 16-bit, mono): no phone speaker plays it and no ear hears it, but
 * the browser counts it as sound, which digital silence is not, and it is long enough to be shown as media (Chrome
 * shows no media notification for less than 5 s). Whole periods, so it loops without a click
 */
export function quietWav(): Blob {
  const rate = 8000;
  const n = rate * 6;
  const v = new DataView(new ArrayBuffer(44 + n * 2));
  const ascii = (at: number, s: string) => new TextEncoder().encode(s).forEach((b, i) => v.setUint8(at + i, b));
  ascii(0, 'RIFF');
  v.setUint32(4, 36 + n * 2, true);
  ascii(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  ascii(36, 'data');
  v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(64 * Math.sin((2 * Math.PI * 20 * i) / rate)), true);
  return new Blob([v.buffer], { type: 'audio/wav' });
}

let audio: HTMLAudioElement | undefined;

function play({ what, title }: { what: string; title: string }) {
  if (!audio) {
    audio = new Audio(URL.createObjectURL(quietWav()));
    audio.loop = true;
  }
  // Refused without the user's activation (a run they did not start): the app is then paused as it would be
  if (audio.paused) audio.play().catch(() => {});
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({ title: what, artist: title });
  navigator.mediaSession.playbackState = 'playing';
}

function stop() {
  if (!audio) return;
  audio.pause();
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = null;
  navigator.mediaSession.playbackState = 'none';
}

/** Plays while what the setting covers runs, and stops when it ends, is stopped, or the setting is turned off */
export function keepAliveWhileRunning() {
  effect(() => {
    const now = playing.value;
    if (now) play(now);
    else stop();
  });
}
