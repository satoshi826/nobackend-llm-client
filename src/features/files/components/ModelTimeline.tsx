// The time line of a 3D model that moves (ModelControls.on-use.tsx): play and pause, which clip, and where it stands
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { MenuItem, Popover } from '../../../components/menu';
import { Chevron, cx, Icon, IconButton, IconPath, SliderTrack } from '../../../components/ui';
import { formatNumber } from '../../../lib/i18n';
import type { Shown } from '../../../lib/scene/model';
import { timeOf, type Play } from '../../../lib/scene/view-light';
import { t } from './model-view-messages';

const PAUSE = 'M8 5v14M16 5v14';
const TENTHS = { minimumFractionDigits: 1, maximumFractionDigits: 1 };

/** Now, frame by frame while `on` */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    let frame = requestAnimationFrame(function next() {
      setNow(Date.now());
      frame = requestAnimationFrame(next);
    });
    return () => cancelAnimationFrame(frame);
  }, [on]);
  return on ? now : 0;
}

/** clips: their names; lengths: theirs in seconds, once the view has read them; children: at the line's right end */
export function ModelTimeline({ play, onPlay, clips, lengths, together, children }: { play: Play; onPlay(play: Play): void; clips: readonly string[]; lengths?: readonly number[]; together: boolean; children?: ComponentChildren }) {
  const [choosing, setChoosing] = useState(false);
  const chooser = useRef<HTMLButtonElement>(null);
  // Held where a finger puts it, it goes on from there
  const goesOn = useRef(false);
  const lengthOf = (clip: Shown) => (clip === 'all' ? Math.max(0, ...(lengths ?? [])) : (lengths?.[clip] ?? 0));
  const length = lengthOf(play.clip);
  const now = useNow(play.playing);
  const at = timeOf(play, length, Math.max(now, play.since));
  const nameOf = (clip: Shown) => (clip === 'all' ? t('clip.all') : clips[clip] || t('clip.unnamed', { n: clip + 1 }));
  const from = (time: number, playing: boolean, clip = play.clip) => onPlay({ clip, playing, time, since: Date.now() });
  const stands = t('clip.at', { at: formatNumber(at, TENTHS), length: formatNumber(length, TENTHS) });
  const choices: Shown[] = [...(together ? ['all' as const] : []), ...clips.keys()];
  const NAME = 'truncate text-xs text-ink';
  return (
    <div role="group" aria-label={t('clip.label')} class="view-tool pointer-events-auto flex h-15 items-center gap-1 rounded-full px-2">
      <IconButton variant="primary" label={t(play.playing ? 'clip.pause' : 'clip.play')} class="size-11 shrink-0 rounded-full!" disabled={!length} onClick={() => from(at, !play.playing)}>
        {play.playing ? <IconPath d={PAUSE} class="size-5" /> : <Icon name="play" class="size-5" />}
      </IconButton>
      <div class="min-w-0 flex-1 px-2">
        <div class="flex h-5 items-center justify-between gap-2">
          {choices.length > 1 ? (
            <button
              ref={chooser}
              type="button"
              aria-haspopup="menu"
              aria-expanded={choosing}
              aria-label={`${t('clip.choose')}: ${nameOf(play.clip)}`}
              // As tall as a finger needs, over the view above the line
              class="relative flex min-w-0 items-center gap-1 rounded-md hover:text-ink-strong pointer-coarse:before:absolute pointer-coarse:before:-inset-x-2 pointer-coarse:before:-top-5 pointer-coarse:before:bottom-0"
              onClick={() => setChoosing(!choosing)}
            >
              <span class={NAME}>{nameOf(play.clip)}</span>
              <Chevron open={choosing} class="size-3" />
            </button>
          ) : (
            <span class={NAME}>{nameOf(play.clip)}</span>
          )}
          <span class={cx('shrink-0 text-xs text-muted tabular-nums', !length && 'invisible')}>{stands}</span>
        </div>
        <SliderTrack
          class="h-6! pointer-coarse:-mb-5 pointer-coarse:h-11! pointer-coarse:-mt-2.5"
          aria-label={t('clip.position')}
          aria-valuetext={stands}
          min={0}
          max={length || 1}
          step={0.01}
          value={at}
          disabled={!length}
          onInput={(e) => {
            goesOn.current ||= play.playing;
            from(Number(e.currentTarget.value), false);
          }}
          // Let go (compat's onChange is onInput)
          onChangeCapture={(e) => {
            if (goesOn.current) from(Number(e.currentTarget.value), true);
            goesOn.current = false;
          }}
        />
      </div>
      {children}
      {choosing && (
        <Popover anchor={chooser.current} onClose={() => setChoosing(false)} placement="top-start" label={t('clip.choose')} class="w-56">
          {choices.map((clip) => (
            <MenuItem
              key={clip}
              checked={clip === play.clip}
              class="pointer-coarse:py-3"
              icon={<Icon name="check" class={cx('mt-0.5 size-4 shrink-0', clip !== play.clip && 'invisible')} />}
              onSelect={() => {
                setChoosing(false);
                if (clip !== play.clip) from(0, play.playing, clip);
              }}
            >
              {nameOf(clip)}
            </MenuItem>
          ))}
        </Popover>
      )}
    </div>
  );
}
