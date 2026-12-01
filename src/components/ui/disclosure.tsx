import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { cx } from './cx';
import { Chevron } from './icons';

/** A summary line that opens and closes the content under it (results, request details) */
export function Disclosure({ summary, defaultOpen = false, class: className, children }: { summary: ComponentChildren; defaultOpen?: boolean; class?: string; children: ComponentChildren }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div class={className}>
      <button type="button" class="flex w-full items-center gap-2 text-left text-muted hover:text-ink" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span class="min-w-0 flex-1">{summary}</span>
        <Chevron open={open} />
      </button>
      <Collapse open={open}>{children}</Collapse>
    </div>
  );
}

/**
 * Accordion body: opens and closes by animating its height (grid rows 0fr <-> 1fr).
 * Content mounts on first open and unmounts after the close animation.
 */
export function Collapse({ open, class: className, children }: { open: boolean; class?: string; children: ComponentChildren }) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) setMounted(true);
  }, [open]);
  const show = open || mounted;
  return (
    <div
      class={cx('collapse-grid', open && 'is-open')}
      aria-hidden={!open}
      {...(!open ? { inert: true } : {})}
      onTransitionEnd={(e) => e.target === e.currentTarget && !open && setMounted(false)}
    >
      <div class="min-h-0 overflow-hidden">{show && <div class={className}>{children}</div>}</div>
    </div>
  );
}
