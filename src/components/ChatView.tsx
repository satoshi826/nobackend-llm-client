// Main conversation screen: (setup, empty screen, or message list) with the header and the input box
// floating over it. Both are translucent glass, so messages scroll on underneath them; their heights are
// measured into --chat-top / --chat-bottom, which the content uses as padding. --chat-fade is the space
// under the input box (the chip row): messages fade out there, since the chips have gaps between them.
import { useLayoutEffect, useRef } from 'preact/hooks';
import { currentId, shownId } from '../state/conversations';
import { chatProviderId, shownSetup } from '../state/setup';
import { Header } from './chat/Header';
import { Composer } from './chat/Composer';
import { InstallNote } from './chat/InstallNote';
import { LossNote } from './chat/LossNote';
import { MessageList, MessageSkeleton } from './chat/MessageList';
import { EmptyState, KeySetup, PassphrasePrompt, ProviderChooser } from './chat/Onboarding';
import { useSwitchMotion } from './chat/switch-motion';
import { cx, PLACEHOLDER_MS, useHeld } from './ui';

export function ChatView() {
  const shown = shownId.value;
  const body = shownSetup.value ?? 'chat';
  // What shows is another conversation's (or a new chat's) while the one chosen is read: it stays, but does nothing
  const stale = currentId.value !== shown;
  // Read for longer than this, a placeholder takes its place
  const waited = useHeld(stale, PLACEHOLDER_MS);
  // Another chosen, what is shown fades out, and what takes its place fades in (docs/design-system.md §3.5 switch)
  const motion = useSwitchMotion(stale, shown);
  const moving = motion === 'out' ? 'switch-out' : motion === 'in' ? 'switch-in' : undefined;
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
      el.style.setProperty('--chat-top', `${topH}px`);
      el.style.setProperty('--chat-bottom', `${bottomH}px`);
      el.style.setProperty('--chat-fade', `${Math.round(fade)}px`);
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (top.current) ro.observe(top.current);
    if (bottom.current) ro.observe(bottom.current);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasComposer]);
  const list = body === 'chat' && shown !== null;
  return (
    <main ref={main} class="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden">
      {/* Before the list, so Tab reaches it before the messages, as it is seen; z-20 draws it over them. On every
          screen, setup included: on a phone its Menu button is the only way to the sidebar and Settings. The two
          measured parts are keyed, so each keeps its own element: unkeyed, the input box's element could be given to
          the div that takes the list's place (a new chat's empty screen), and the observer above would go on
          measuring that div, which its own sizes pad */}
      <div key="top" ref={top} class="pointer-events-none absolute inset-x-0 top-0 z-20 [&>*]:pointer-events-auto">
        <Header />
      </div>
      {body === 'chat' && waited ? (
        <MessageSkeleton />
      ) : body === 'chat' && motion === 'hidden' ? (
        // Opened while another conversation's messages are still held (from the Files tab): those are not shown
        <div class="flex-1" />
      ) : list ? (
        // The list scrolls under the header and the input box (its content is padded by their heights)
        // One list per conversation: opening a conversation starts at its bottom (no scroll state carried over)
        <MessageList key={shown} inert={stale} class={moving} />
      ) : (
        <div class={cx('flex min-h-0 flex-1 flex-col', body === 'chat' && moving)} inert={body === 'chat' && stale} style={{ paddingTop: 'var(--chat-top)', paddingBottom: 'var(--chat-bottom)' }}>
          {/* The data was emptied: told above whichever setup screen follows (state/mirror.ts) */}
          <LossNote />
          {body === 'choose' ? <ProviderChooser /> : body === 'key' ? <KeySetup providerId={chatProviderId.value} /> : body === 'passphrase' ? <PassphrasePrompt /> : <EmptyState />}
        </div>
      )}
      {hasComposer && (
        <div key="bottom" ref={bottom} class="pointer-events-none absolute inset-x-0 bottom-0 z-20 [&>*]:pointer-events-auto">
          <InstallNote />
          <Composer />
        </div>
      )}
    </main>
  );
}
