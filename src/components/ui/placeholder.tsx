// What stands for content on its way (docs/design-system.md §2 "What is chosen shows at once"): nothing while the wait
// is too short to be seen, then a placeholder shaped and placed like what it stands for, so what takes its place moves
// nothing. A spinner is for work in progress (a busy control, something being made), not for content being read.
import type { ComponentChildren } from 'preact';
import { t } from '../messages';
import { cx } from './cx';
import { useHeld } from './hooks';

/** How long a wait shows nothing new: past it, a placeholder (the same everywhere) */
export const PLACEHOLDER_MS = 200;

/** Its children once it has been drawn for PLACEHOLDER_MS: for a placeholder of what is on its way since it was drawn */
export function Later({ children }: { children: ComponentChildren }) {
  return useHeld(true, PLACEHOLDER_MS) ? <>{children}</> : null;
}

/** A placeholder, fading in and pulsing, its shape made of Bones; label: what is on its way, for screen readers */
export function Placeholder({ label, class: cls, children }: { label?: string; class?: string; children: ComponentChildren }) {
  return (
    <div role="status" aria-label={label ?? t('ui.loading')} class={cx('fade-in', cls)}>
      <div aria-hidden="true" class="contents motion-safe:[&>*]:animate-pulse">
        {children}
      </div>
    </div>
  );
}

/**
 * A part of a placeholder where a line of text, a control or a picture will be: its size and place given by `class`,
 * and its corners too when they are not a line's
 */
export function Bone({ class: cls = '', style }: { class?: string; style?: Record<string, string> }) {
  return <div class={cx('bg-glass-strong', !/\brounded-/.test(cls) && 'rounded-md', cls)} style={style} />;
}

/** Lines of text, as a paragraph's run: `widths` of the column each */
export function BoneLines({ widths, class: cls }: { widths: string[]; class?: string }) {
  return (
    <div class={cls}>
      {widths.map((w, i) => (
        <Bone key={i} class="my-2 h-3" style={{ width: w }} />
      ))}
    </div>
  );
}
