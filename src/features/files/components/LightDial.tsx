// Where a 3D model's light comes from, turned on a dial (ModelTabs.tsx)
import { useRef } from 'preact/hooks';
import { cx } from '../../../components/ui';
import type { SunState } from '../../../lib/scene/model';
import { t } from './model-view-messages';

/** The least height the light is turned to: lower, its shadows have no end */
const LOWEST = 2;
/** How far a drag goes from overhead to the horizon, in CSS pixels: longer than the dial, to turn it finely */
const REACH = 70;
/** How far the knob goes from the middle, in CSS pixels */
const TRAVEL = 30;

type Direction = Pick<SunState, 'azimuth' | 'elevation'>;

/** A direction in words, as the dial and what stands beside it say it */
export const directionText = ({ azimuth, elevation }: Direction) => t('light.directionValue', { azimuth: Math.round(azimuth), elevation: Math.round(elevation) });

/**
 * The sky seen from above: the middle is overhead, the rim the horizon, the lower side the model's front. Dragged it
 * turns, a press puts the light there, the arrow keys move it
 */
export function LightDial({ value: { azimuth, elevation }, disabled, onChange }: { value: Direction; disabled: boolean; onChange(d: Direction): void }) {
  const from = useRef<{ id: number; x: number; y: number; at: [number, number]; moved: boolean } | null>(null);
  const out = 1 - Math.min(90, Math.max(0, elevation)) / 90;
  const turn = (azimuth * Math.PI) / 180;
  const at: [number, number] = [out * Math.sin(turn), out * Math.cos(turn)];
  /** The light at a point of the dial (1 from its middle to its rim) */
  const put = (x: number, y: number) => {
    const r = Math.min(1, Math.hypot(x, y));
    onChange({ azimuth: r < 0.02 ? azimuth : (Math.atan2(x, y) * 180) / Math.PI, elevation: Math.max(LOWEST, 90 * (1 - r)) });
  };
  const keys: Record<string, Direction> = {
    ArrowLeft: { azimuth: azimuth - 10, elevation },
    ArrowRight: { azimuth: azimuth + 10, elevation },
    ArrowUp: { azimuth, elevation: Math.min(90, elevation + 5) },
    ArrowDown: { azimuth, elevation: Math.max(LOWEST, elevation - 5) }
  };
  return (
    <div
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={t('light.direction')}
      aria-disabled={disabled}
      aria-valuemin={-180}
      aria-valuemax={180}
      aria-valuenow={Math.round(azimuth)}
      aria-valuetext={directionText({ azimuth, elevation })}
      class={cx('relative size-21 shrink-0 touch-none rounded-full border border-line-strong bg-sunken transition-colors duration-200 select-none', disabled ? 'cursor-not-allowed opacity-40' : 'cursor-grab hover:border-ink/50 active:cursor-grabbing')}
      onPointerDown={(e) => {
        if (disabled || (from.current && !e.isPrimary)) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        from.current = { id: e.pointerId, x: e.clientX, y: e.clientY, at, moved: false };
      }}
      onPointerMove={(e) => {
        const f = from.current;
        if (f?.id !== e.pointerId) return;
        const [dx, dy] = [e.clientX - f.x, e.clientY - f.y];
        if (!f.moved && Math.hypot(dx, dy) < 3) return;
        f.moved = true;
        put(f.at[0] + dx / REACH, f.at[1] + dy / REACH);
      }}
      onPointerUp={(e) => {
        const f = from.current;
        if (f?.id !== e.pointerId) return;
        from.current = null;
        if (f.moved) return;
        const box = e.currentTarget.getBoundingClientRect();
        put((e.clientX - box.left - box.width / 2) / TRAVEL, (e.clientY - box.top - box.height / 2) / TRAVEL);
      }}
      onPointerCancel={(e) => {
        if (from.current?.id === e.pointerId) from.current = null;
      }}
      onKeyDown={(e) => {
        const next = keys[e.key];
        if (!next || disabled) return;
        e.preventDefault();
        onChange({ ...next, azimuth: ((((next.azimuth + 180) % 360) + 360) % 360) - 180 });
      }}
    >
      <span aria-hidden="true" class="absolute inset-1/4 rounded-full border border-line" />
      <span aria-hidden="true" class="absolute top-1/2 left-1/2 size-5 rounded-full bg-accent" style={{ transform: `translate(calc(-50% + ${at[0] * TRAVEL}px), calc(-50% + ${at[1] * TRAVEL}px))` }} />
    </div>
  );
}
