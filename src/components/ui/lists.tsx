import type { RefObject } from 'preact';
import { createContext } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';

/**
 * A long list drawn in batches as it scrolls: the first `first` items at once (`batch` unless given), then `batch` more
 * each time `mark` (an element put after the list, see MoreMark) comes within 1200px of the bottom of `root` (none:
 * only the first batch). Starts again from the first batch when anything in `restart` changes
 */
export function useBatches(total: number, batch: number, root: RefObject<HTMLElement | null> | null, restart: readonly unknown[], first = batch) {
  const mark = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(first);
  // oxlint-disable-next-line react/exhaustive-deps -- `restart` is the caller's list of what starts it again
  useEffect(() => setLimit(first), restart);
  useEffect(() => {
    const el = mark.current;
    const area = root?.current;
    if (!area || !el) return;
    const io = new IntersectionObserver((seen) => seen.some((e) => e.isIntersecting) && setLimit((n) => n + batch), { root: area, rootMargin: '0px 0px 1200px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [limit, total, batch, root]);
  return { limit, mark, more: total > limit };
}

/** Put after a list drawn with useBatches: the next batch is drawn when this comes near the bottom of the view */
export function MoreMark({ batches }: { batches: { mark: RefObject<HTMLDivElement | null>; more: boolean } }) {
  return batches.more ? <div ref={batches.mark} class="h-px" /> : null;
}

/**
 * The scrolling area around (a list, the conversation): what is drawn inside measures "near the screen" against it,
 * since a margin around the window does not reach past the edges of a scrolling area
 */
export const ScrollArea = createContext<RefObject<HTMLElement | null> | null>(null);
