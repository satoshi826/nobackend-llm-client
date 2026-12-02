// The messages of the open conversation (follows the bottom while new content arrives).
// Only the latest messages are rendered when a conversation opens; older ones are added as the user scrolls up,
// so opening a long conversation costs the same as a short one. A long one's older messages are read after its
// latest ones show: they join the path above what is rendered, and nothing on screen moves.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { shownPath } from '../../state/conversations';
import { suggestingFor } from '../../state/suggestions';
import { MessageItem } from '../MessageItem';
import { ScrollArea } from '../ui';
import { t } from './messages';

/** Messages rendered at first, and added each time the top comes near: a few screens of usual answers (a page that does not fill the screen loads the next at once) */
const PAGE = 8;

/** inert: what it shows is no longer the open conversation's (the one chosen is being read) */
export function MessageList({ inert }: { inert?: boolean }) {
  const path = shownPath.value;
  const scroller = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  /** Where the last scroll left the list: moving up from it is the user's own scrolling */
  const lastTop = useRef(0);
  /** Distance from the bottom of what was shown, kept while a page is added above */
  const anchor = useRef<number | null>(null);
  // The oldest message rendered: by its id, so neither new messages at the end nor older ones read later move it
  const [oldest, setOldest] = useState(() => {
    const at = Math.max(0, path.length - PAGE);
    return { id: path[at]?.id, at };
  });
  const found = path.findIndex((m) => m.id === oldest.id);
  // Gone from the path (another version chosen): from the same place, still at least a page
  const from = found >= 0 ? found : Math.min(oldest.at, Math.max(0, path.length - PAGE));
  const last = path[path.length - 1];
  // Also scroll to the bottom when reply suggestions are added
  const lastLen = last ? last.parts.reduce((n, p) => n + ('text' in p ? (p as { text: string }).text.length : 0), 0) + last.parts.length + (last.suggestions?.length ?? 0) + (suggestingFor.value === last.id ? 1 : 0) : 0;

  /**
   * Follow the end. Where this leaves the list is where the user's next move is measured from: the end may be above
   * where it was (an answer that goes on loses its footer before its next step shows), and the scroll event of this
   * move comes later, after the content may have grown again
   */
  const toEnd = (el: HTMLDivElement) => {
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
  };

  // At its end from the first frame: the list that takes another's place shows its bottom where the other's was
  useLayoutEffect(() => {
    if (scroller.current) toEnd(scroller.current);
  }, []);
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) toEnd(el);
  }, [path.length, lastLen]);
  // Content can grow after rendering (images loading, code highlighting): keep following the bottom. Not while a
  // message is edited in the list: its box grows where it is, and following the bottom would push it under the header
  useEffect(() => {
    const el = scroller.current;
    const inner = el?.firstElementChild;
    if (!el || !inner) return;
    const ro = new ResizeObserver(() => {
      const editing = document.activeElement instanceof HTMLTextAreaElement && el.contains(document.activeElement);
      if (stick.current && !editing) toEnd(el);
    });
    ro.observe(inner);
    return () => ro.disconnect();
  }, []);

  // Near the top, render the previous page. Observed again after each page, so a page that does not fill
  // the screen loads the next one too
  useEffect(() => {
    const el = scroller.current;
    const mark = top.current;
    if (!el || !mark || from === 0) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        anchor.current = el.scrollHeight - el.scrollTop;
        const at = Math.max(0, from - PAGE);
        setOldest({ id: path[at].id, at });
      },
      { root: el, rootMargin: '800px 0px 0px 0px' }
    );
    io.observe(mark);
    return () => io.disconnect();
  }, [from, path]);
  // Keep what the user is reading in place when older messages are added above it (no layout shift)
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && anchor.current !== null && !stick.current) el.scrollTop = el.scrollHeight - anchor.current;
    anchor.current = null;
  }, [from]);

  return (
    <div
      ref={scroller}
      inert={inert}
      class="chat-scroll scroll-thin flex-1 overflow-y-auto [overflow-anchor:none]"
      onScroll={(e) => {
        const el = e.currentTarget as HTMLDivElement;
        // Following the end stops only when the list moved up, away from it: content that grew a lot at once (an
        // error with its buttons) before this event came is no reason to stop
        const nearEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        stick.current = nearEnd || (stick.current && el.scrollTop >= lastTop.current);
        lastTop.current = el.scrollTop;
      }}
    >
      <ScrollArea.Provider value={scroller}>
      <div class="mx-auto max-w-3xl px-4" style={{ paddingTop: 'calc(var(--chat-top, 0px) + 1rem)', paddingBottom: 'calc(var(--chat-bottom, 0px) + 1rem)' }}>
        <div ref={top} aria-hidden="true" />
        {path.slice(from).map((m, i, shown) => (
          <MessageItem key={m.id} m={m} isLast={i === shown.length - 1} />
        ))}
      </div>
      </ScrollArea.Provider>
    </div>
  );
}

/** Widths of the text lines of the placeholder's answers, as answers' lines run */
const ANSWER_LINES = [
  ['96%', '88%', '100%', '62%'],
  ['92%', '100%', '84%', '97%', '45%']
];

/**
 * What shows in place of the list while a conversation's first messages are read, once that takes long enough to be
 * seen: an answer, a question and an answer, laid out as messages are and standing at the bottom, where the list's last
 * message will, so the list that takes its place moves nothing
 */
export function MessageSkeleton() {
  const answer = (widths: string[]) => (
    <div class="py-3">
      {widths.map((w) => (
        <div key={w} class="my-2 h-3 rounded-md bg-glass-strong" style={{ width: w }} />
      ))}
    </div>
  );
  return (
    <div class="fade-in flex min-h-0 flex-1 flex-col justify-end overflow-hidden" role="status" aria-label={t('list.loading')}>
      <div
        class="mx-auto w-full max-w-3xl px-4 motion-safe:animate-pulse"
        style={{ paddingTop: 'calc(var(--chat-top, 0px) + 1rem)', paddingBottom: 'calc(var(--chat-bottom, 0px) + 1rem)' }}
      >
        {answer(ANSWER_LINES[0])}
        <div class="flex justify-end py-3">
          <div class="h-12 w-[45%] rounded-2xl bg-glass-strong" />
        </div>
        {answer(ANSWER_LINES[1])}
      </div>
    </div>
  );
}
