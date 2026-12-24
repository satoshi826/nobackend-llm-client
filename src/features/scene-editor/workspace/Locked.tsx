// While the model works on the scene, editing waits (store.ts locked): what the workspace adds to that. The bar at the
// view's foot says so (ModelChanges.tsx); an edit that was tried is answered where the user tried it, with the one way
// in: to stop the model.
import { useSignalEffect } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Popover } from '../../../components/menu';
import { Button, Icon } from '../../../components/ui';
import type { Editor } from '../core/editor';
import type { EditorStore } from '../store';
import { t } from '../texts';

type Place = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

const isTyped = (el: Element | null) => el instanceof HTMLInputElement && el.type === 'text';

/** Where the user last pressed, or for a key, what had the focus */
let last: { place: Place; focus: HTMLElement | null } = { place: { left: 0, top: 0, width: 0, height: 0 }, focus: null };

/**
 * Keeps, for the workspace in `root`, where the user last pressed, and whether a number is being typed in it, which a
 * lock waits for; what a lock finds half begun in the view ends.
 */
export function useLock(editor: Editor, root: { current: HTMLElement | null }): void {
  const { store } = editor;
  useEffect(() => {
    const seen = (e: Event) => {
      const at = document.activeElement;
      const focus = at instanceof HTMLElement && at !== document.body ? at : null;
      if (e instanceof PointerEvent) last = { place: { left: e.clientX, top: e.clientY, width: 0, height: 0 }, focus };
      else if (focus) last = { place: focus.getBoundingClientRect(), focus };
    };
    const typing = () => (store.typing.value = isTyped(document.activeElement) && !!root.current?.contains(document.activeElement));
    for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, seen, true);
    // As they bubble: a field has given its number by then, which is still the edit under way
    for (const type of ['focusin', 'focusout', 'keyup']) window.addEventListener(type, typing);
    return () => {
      for (const type of ['pointerdown', 'keydown']) window.removeEventListener(type, seen, true);
      for (const type of ['focusin', 'focusout', 'keyup']) window.removeEventListener(type, typing);
      store.typing.value = false;
    };
  }, [store, root]);
  useSignalEffect(() => {
    if (store.locked.value) store.pickingFocus.value = false;
    // Refused, a drag in the view or the timeline is over: its handles go back to where the scene has them
    if (store.tried.value) editor.drag.peek()?.cancel();
  });
}

/** Whether a key would set the control that has the focus */
const sets = (e: KeyboardEvent) =>
  !(e.metaKey || e.ctrlKey || e.altKey) && (e.target instanceof HTMLSelectElement ? !/^(Tab|Escape|Shift)$/.test(e.key) : /^(Enter|Arrow.*)$/.test(e.key));

/**
 * Handlers of the workspace's root: while the scene is locked, a press on a control that would edit it (`data-edits`)
 * is answered before the control takes it, so that nothing is typed or picked for nothing.
 */
export function lockGate(store: EditorStore) {
  const stop = (e: Event, said = true) => {
    if (!store.locked.peek() || !(e.target instanceof Element) || !e.target.closest('[data-edits]')) return;
    e.preventDefault();
    e.stopPropagation();
    if (said) store.may();
  };
  return {
    // A finger may be about to scroll: its tap is answered as it ends
    onPointerDownCapture: (e: PointerEvent) => stop(e, e.pointerType !== 'touch'),
    onClickCapture: (e: MouseEvent) => stop(e),
    onKeyDownCapture: (e: KeyboardEvent) => sets(e) && stop(e)
  };
}

/** The answer to an edit tried while locked, where it was tried: until the user goes on, or the lock ends */
export function Tried({ editor }: { editor: Editor }) {
  const { store } = editor;
  return store.tried.value && store.locked.value ? <Answer store={store} /> : null;
}

function Answer({ store }: { store: EditorStore }) {
  const [{ place, focus }] = useState(last);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const text = useRef<HTMLParagraphElement>(null);
  const close = () => (store.tried.value = false);
  useLayoutEffect(
    () => () => {
      close();
      // The focus goes back to what was tried, unless the user has taken it elsewhere
      if (text.current?.closest('[role="dialog"]')?.contains(document.activeElement) && focus?.isConnected) focus.focus();
    },
    // oxlint-disable-next-line react/exhaustive-deps -- once, as it goes
    []
  );
  return (
    <>
      <span
        aria-hidden="true"
        class="pointer-events-none absolute"
        ref={(el) => {
          const box = el?.offsetParent?.getBoundingClientRect();
          if (!el || !box || anchor) return;
          Object.assign(el.style, { left: `${place.left - box.left}px`, top: `${place.top - box.top}px`, width: `${place.width}px`, height: `${place.height}px` });
          setAnchor(el);
        }}
      />
      {anchor && (
        <Popover anchor={anchor} role="dialog" placement="bottom-start" label={t('locked')} onClose={close} class="w-72 p-3">
          <p ref={text} class="text-[13px] font-medium text-ink-strong">
            {t('locked')}
          </p>
          <p class="mt-1 text-xs text-muted">{t('locked.stays')}</p>
          {/* A key still held from the edit that was tried is no press of it */}
          <Button size="dense" variant="outline" class="mt-2.5" onKeyDown={(e) => e.repeat && e.preventDefault()} onClick={() => (close(), store.writer?.stop())}>
            <Icon name="stop" />
            {t('locked.stop')}
          </Button>
        </Popover>
      )}
    </>
  );
}
