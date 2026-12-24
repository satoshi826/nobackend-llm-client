// Main conversation screen: (setup, empty screen, or message list) with the header and the input box
// floating over it. Both are translucent glass, so messages scroll on underneath them; their heights are
// measured into --chat-top / --chat-bottom, which the content uses as padding. --chat-fade is the space
// under the input box (the chip row): messages fade out there, since the chips have gaps between them.
import { useLayoutEffect, useRef } from 'preact/hooks';
import { newChat } from '../../state/conversations';
import { currentId, shownId } from '../../state/screen/open';
import { chatProviderId, shownSetup } from '../../state/screen/setup';
import { Header } from './Header';
import { Composer } from './Composer';
import { TaskLine } from './TaskCard';
import { KeepNote } from './KeepNote';
import { LossNote } from './LossNote';
import { MessageList, MessageSkeleton } from './MessageList';
import { EmptyState, KeySetup, ProviderChooser } from './Onboarding';
import { moving } from '../../state/screen/motion';
import { cx, PLACEHOLDER_MS, useHeld } from '../ui';
import { sheetCovers } from '../../state/screen/pane';
import { layoutWidth, pane } from '../../state/screen/ui';
import { lazyComponent } from '../lazy';

/** The pane's sheet while its code loads: half the screen over the input box */
const SheetPlaceholder = () => <div class="glass mx-2 mb-1.5 h-[50dvh] rounded-[22px]" />;

/** On a phone, the pane beside the chat is a sheet over the input box (state/screen/pane.ts); its code loads as it first opens */
const PaneSheet = lazyComponent(() => import('../preview/Pane').then((m) => m.PaneSheet), { placeholder: SheetPlaceholder });

/**
 * Whether another conversation's messages, still held while the one chosen is read, are left out: once the chat's
 * body moved to the one chosen (docs/design-system.md "Motion" `swap`: they leave in its picture), and when this screen
 * opened while they were held (from the Files tab). Otherwise they stay as they are, doing nothing, until the chosen
 * one's take their place
 */
function useLeftOut(stale: boolean): boolean {
  const out = useRef<boolean | null>(null);
  if (!stale) out.current = false;
  else if (out.current === null || moving('chat')) out.current = true;
  return out.current;
}

export function ChatView() {
  const shown = shownId.value;
  const body = shownSetup.value ?? 'chat';
  // What shows is another conversation's (or a new chat's) while the one chosen is read: it stays, but does nothing
  const stale = currentId.value !== shown;
  // Read for longer than this, a placeholder takes its place
  const waited = useHeld(stale, PLACEHOLDER_MS);
  const leftOut = useLeftOut(stale);
  const main = useRef<HTMLElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const hasComposer = body === 'chat';
  useLayoutEffect(() => {
    const el = main.current;
    if (!el) return;
    // Every size is read before anything is set: a property set between two reads makes the browser work out the
    // styles of the whole screen again (they are inherited), once for each read
    const measure = () => {
      const topH = top.current?.offsetHeight ?? 0;
      const bottomH = bottom.current?.offsetHeight ?? 0;
      const box = bottom.current?.querySelector('[data-composer-box]');
      const fade = box ? Math.max(0, el.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom) : 0;
      // On the root: the copy of the chat's body that leaves as another conversation comes in (src/state/screen/motion.ts)
      // is drawn outside this element, and takes them from the root
      const root = document.documentElement.style;
      root.setProperty('--chat-top', `${topH}px`);
      root.setProperty('--chat-bottom', `${bottomH}px`);
      root.setProperty('--chat-fade', `${Math.round(fade)}px`);
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (top.current) ro.observe(top.current);
    if (bottom.current) ro.observe(bottom.current);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasComposer]);
  const list = body === 'chat' && shown !== newChat.value.id;
  const covered = hasComposer && sheetCovers.value;
  return (
    <main ref={main} class="motion-main relative flex h-full min-w-0 flex-1 flex-col overflow-hidden md:min-w-[360px]">
      {/* Before the list, so Tab reaches it before the messages, as it is seen; z-20 draws it over them. On every
          screen, setup included: on a phone its Menu button is the only way to the sidebar and Settings. The two
          measured parts are keyed, so each keeps its own element: unkeyed, the input box's element could be given to
          the div that takes the list's place (a new chat's empty screen), and the observer above would go on
          measuring that div, which its own sizes pad. As another conversation is chosen, the body moves under them
          (motion-chat), and they stay as they are */}
      <div key="top" ref={top} inert={covered} class="motion-chat-top pointer-events-none absolute inset-x-0 top-0 z-20 [&>*]:pointer-events-auto">
        <Header />
      </div>
      <div key="body" inert={covered} class="motion-chat flex min-h-0 flex-1 flex-col">
        {body === 'chat' && waited ? (
          <MessageSkeleton />
        ) : body === 'chat' && leftOut ? (
          <div class="flex-1" />
        ) : list ? (
          // The list scrolls under the header and the input box (its content is padded by their heights)
          // One list per conversation: opening a conversation starts at its bottom (no scroll state carried over)
          <MessageList key={shown} inert={stale} />
        ) : (
          <div class="flex min-h-0 flex-1 flex-col" inert={body === 'chat' && stale} style={{ paddingTop: 'var(--chat-top)', paddingBottom: 'var(--chat-bottom)' }}>
            {/* The data was emptied: told above whichever setup screen follows (state/mirror.ts) */}
            <LossNote />
            {body === 'choose' ? <ProviderChooser /> : body === 'key' ? <KeySetup providerId={chatProviderId.value} /> : <EmptyState />}
          </div>
        )}
      </div>
      {hasComposer && (
        <div
          key="bottom"
          ref={bottom}
          data-reflow-frame
          // Under a sheet that covers the chat it reaches the top of the screen, and the sheet takes what is left
          class={cx('motion-chat-bottom pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col justify-end [&>*]:pointer-events-auto', covered && 'top-[calc(env(safe-area-inset-top)+0.375rem)]')}
        >
          <KeepNote />
          {pane.value && layoutWidth.value === 'phone' && <PaneSheet />}
          <TaskLine />
          <Composer />
        </div>
      )}
    </main>
  );
}
