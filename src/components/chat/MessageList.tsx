// The messages of the open conversation (follows the bottom while new content arrives).
// Only the latest messages are rendered when a conversation opens; older ones are added as the user scrolls up,
// so opening a long conversation costs the same as a short one. A long one's older messages are read after its
// latest ones show: they join the path above what is rendered, and nothing on screen moves.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { shownId, shownPath, shownWaiting } from '../../state/screen/open';
import { runs } from '../../state/runs';
import { turnOf } from '../../state/waiting';
import { messageToSee } from '../../state/screen/ui';
import { isSuggesting } from '../../state/suggestions';
import { GoOnAsk } from './TaskCard';
import { MessageItem } from './MessageItem';
import { Bone, BoneLines, Placeholder, ScrollArea } from '../ui';
import { t } from './messages';

/** Messages rendered at first, and added each time the top comes near: a few screens of usual answers (a page that does not fill the screen loads the next at once) */
const PAGE = 8;

/** inert: what it shows is no longer the open conversation's (the one chosen is being read) */
export function MessageList({ inert }: { inert?: boolean }) {
  const path = shownPath.value;
  // Sent while an answer is being written: at the end already, and the same elements once they are taken in
  const waiting = shownWaiting.value;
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
  const suggesting = !!last && isSuggesting(last);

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
  // A message sent just now shows, wherever the user was reading
  const newest = waiting.at(-1);
  const sentAt = useRef(newest?.createdAt ?? 0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !newest || newest.createdAt <= sentAt.current) return;
    sentAt.current = newest.createdAt;
    stick.current = true;
    toEnd(el);
  }, [newest]);
  // The path changes when a message starts or ends (a message being written grows in its own view, followed below), and
  // when reply suggestions are asked for or arrive
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) toEnd(el);
  }, [path.length, last, suggesting]);
  // Content can grow after rendering (images loading, code highlighting), and so can the input box over its end (its
  // padding, so the border box): keep following the bottom. Not while a message is edited in the list: its box grows
  // where it is, and following the bottom would push it under the header
  useEffect(() => {
    const el = scroller.current;
    const inner = el?.firstElementChild;
    if (!el || !inner) return;
    const ro = new ResizeObserver(() => {
      const editing = document.activeElement instanceof HTMLTextAreaElement && el.contains(document.activeElement);
      if (stick.current && !editing) toEnd(el);
    });
    ro.observe(inner, { box: 'border-box' });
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
        const oldest = path[at];
        if (oldest) setOldest({ id: oldest.id, at });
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

  // A message asked to be seen: drawn first when it is older than what is, then in the middle (the last one: the end)
  const see = messageToSee.value;
  useLayoutEffect(() => {
    const el = scroller.current;
    const at = see ? path.findIndex((m) => m.id === see) : -1;
    const target = path[at];
    if (!el || !target) return;
    if (at < from) return setOldest({ id: target.id, at });
    messageToSee.value = null;
    stick.current = target === last;
    if (stick.current) toEnd(el);
    else el.querySelector(`[data-message-id="${target.id}"]`)?.scrollIntoView({ block: 'center' });
  }, [see, path, from, last]);

  return (
    <div
      ref={scroller}
      inert={inert}
      class="chat-scroll scroll-thin flex-1 overflow-y-auto [overflow-anchor:none]"
      data-reflow-frame
      onScroll={(e) => {
        const el = e.currentTarget;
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
        {[...path.slice(from), ...waiting].map((m, i) => (
          <MessageItem key={m.id} m={m} isLast={m === last && !(newest && turnOf(shownId.value))} waits={i >= path.length - from} />
        ))}
        {/* Where the answer to come starts: as it does, nothing above moves */}
        {(newest ?? last)?.role === 'user' && runs.value.has(shownId.value) && <div class="h-11" />}
        <GoOnAsk />
      </div>
      </ScrollArea.Provider>
    </div>
  );
}

/** Widths of the text lines of the placeholder's answers, as answers' lines run */
const ANSWER_LINES: [string[], string[]] = [
  ['96%', '88%', '100%', '62%'],
  ['92%', '100%', '84%', '97%', '45%']
];

/**
 * What shows in place of the list while a conversation's first messages are read, once that takes long enough to be
 * seen: an answer, a question and an answer, laid out as messages are and standing at the bottom, where the list's last
 * message will, so the list that takes its place moves nothing
 */
export function MessageSkeleton() {
  return (
    <Placeholder label={t('list.loading')} class="flex min-h-0 flex-1 flex-col justify-end overflow-hidden">
      <div class="mx-auto w-full max-w-3xl px-4" style={{ paddingTop: 'calc(var(--chat-top, 0px) + 1rem)', paddingBottom: 'calc(var(--chat-bottom, 0px) + 1rem)' }}>
        <BoneLines widths={ANSWER_LINES[0]} class="py-3" />
        <div class="flex justify-end py-3">
          <Bone class="h-12 w-[45%] rounded-2xl" />
        </div>
        <BoneLines widths={ANSWER_LINES[1]} class="py-3" />
      </div>
    </Placeholder>
  );
}
