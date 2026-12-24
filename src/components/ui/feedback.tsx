import type { ComponentChildren } from 'preact';
import { cx } from './cx';
import { Icon, type IconName } from './icons';

export function Badge({ children, tone = 'zinc', title }: { children: ComponentChildren; tone?: 'zinc' | 'green' | 'amber' | 'sky' | 'rose'; title?: string }) {
  // Only ok (green), warn (amber) and danger (rose) carry meaning; everything else is neutral, in body ink: muted text
  // at 11 px on glass-strong stays under 4.5:1
  const toneCls = {
    zinc: 'bg-glass-strong text-ink',
    green: 'bg-ok-soft text-ok',
    amber: 'bg-warn-soft text-warn',
    sky: 'bg-glass-strong text-ink',
    rose: 'bg-danger-soft text-danger'
  }[tone];
  return (
    <span data-tip={title} class={cx('inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium', toneCls)}>
      {children}
    </span>
  );
}

/** Small spinning ring for work in progress (static when the user prefers reduced motion) */
export function Spinner({ class: className = 'size-3.5' }: { class?: string }) {
  return (
    <svg class={cx(className, 'shrink-0 motion-safe:animate-spin')} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-opacity="0.25" stroke-width="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="3" stroke-linecap="round" />
    </svg>
  );
}

/** Text with a moving highlight, for "working on it" labels */
export function Shimmer({ children, class: className }: { children: ComponentChildren; class?: string }) {
  return <span class={cx('text-shimmer', className)}>{children}</span>;
}

/** Three bouncing dots */
export function Dots() {
  return (
    <span class="typing-dots" aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}

/** What a list or screen shows when it has nothing: centered and muted, an icon above, an optional action below */
export function EmptyState({ icon, compact, class: className, children }: { icon?: IconName; compact?: boolean; class?: string; children: ComponentChildren }) {
  return (
    <div class={cx('text-center text-muted', compact ? 'px-2 py-3 text-xs' : 'py-8 text-sm', className)}>
      {icon && <Icon name={icon} class={cx('mx-auto text-faint', compact ? 'mb-1.5 size-5' : 'mb-3 size-8')} />}
      {children}
    </div>
  );
}

/** What goes on: an approval waits for the user, an answer is being written, a task runs */
export type Live = 'approval' | 'answer' | 'task';

/** The small mark of what goes on; label: what it says where no text beside it does */
export function Mark({ kind, label, class: className }: { kind: Live; label?: string; class?: string }) {
  return (
    <span
      class={cx('shrink-0 rounded-full', kind === 'task' ? 'size-2 border-2 border-accent motion-safe:animate-pulse' : kind === 'approval' ? 'size-1.5 bg-warn' : 'size-1.5 bg-accent motion-safe:animate-pulse', className)}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    />
  );
}
