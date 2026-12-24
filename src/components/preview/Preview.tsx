// The preview: every file and image opens in it, over the screen it was opened from, translucent so that screen shows
// (blurred) behind it; on a phone it fills the screen. Its bar: the item's name and actions, then close; under them
// where the item is, its place in the set and the steps to the others (also the arrow keys, and a swipe on a picture).
// Below, what the item holds: a stored file as the feature that registered it draws it (extensions.ts filePreview), an
// image a message holds itself in MediaViewer. The bar's own controls stay as the items change, so the keyboard stays
// on them; what each item puts in the bar it gives with PreviewBar. Closing it and stepping ask first when the item
// holds changes not saved (unsaved.ts)
import { createContext, type ComponentChildren } from 'preact';
import { createPortal } from 'preact/compat';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { formatNumber } from '../../lib/i18n';
import { preview, previewAddress, type HeldImage } from '../../state/screen/preview';
import { useDialog } from '../dialog';
import { filePreview } from '../extensions';
import { lazyComponent } from '../lazy';
import { PicturePlaceholder } from '../placeholders';
import { Icon, IconButton, Placeholder, cx } from '../ui';
import { t } from './messages';
import { leavePreview, stepFromPreview } from './unsaved';

/** Whether the item is shown in the pane beside the chat (Pane.tsx), where it can be edited, not in the preview */
export const InPane = createContext(false);

/**
 * Where in the bar an item's own parts go (the preview's, or the pane's: Pane.tsx). float: whether the bar lies over the
 * item, which then takes the whole pane; the preview's own never does
 */
export const Slots = createContext<{ title: HTMLElement; actions: HTMLElement; place: HTMLElement; float?(on: boolean): void } | null>(null);

/**
 * What an item puts in the preview's bar: its name, what can be done with it, and where it is (under its name). over: in
 * the pane the bar lies over the item (a view that fills it)
 */
export function PreviewBar({ title, actions, place, over = false }: { title: ComponentChildren; actions?: ComponentChildren; place?: ComponentChildren; over?: boolean }) {
  const slots = useContext(Slots);
  const float = slots?.float;
  useLayoutEffect(() => {
    if (!over) return;
    float?.(true);
    return () => float?.(false);
  }, [over, float]);
  if (!slots) return null;
  return (
    <>
      {createPortal(<>{title}</>, slots.title)}
      {createPortal(<>{actions}</>, slots.actions)}
      {createPortal(<>{place}</>, slots.place)}
    </>
  );
}

/** A picture while the viewer's code loads */
function PictureBody() {
  return (
    <Placeholder class="grid min-h-0 flex-1 place-items-center p-2">
      <PicturePlaceholder />
    </Placeholder>
  );
}

const MediaViewer = lazyComponent(() => import('../media/Viewer').then((m) => m.MediaViewer), { placeholder: PictureBody });

function Held({ image }: { image: HeldImage }) {
  return (
    <MediaViewer
      item={image}
      title={
        <>
          <Icon name="image" class="ml-1.5 size-4 shrink-0 text-muted" />
          <span class="min-w-0 truncate text-sm font-medium text-ink-strong" data-tip={image.name}>
            {image.name}
          </span>
        </>
      }
    />
  );
}

/** Not while typing, in a list the arrow keys move in, or in a dialog over the preview */
const OWN_ARROWS = 'input, textarea, select, [contenteditable], [role="tablist"], [role="menu"], [role="listbox"], [role="slider"]';

export function Preview() {
  const p = preview.value;
  const root = useRef<HTMLDivElement>(null);
  const [title, setTitle] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [place, setPlace] = useState<HTMLElement | null>(null);
  // Back closes it as its button does: asking first when a change is not saved
  useDialog(root, { onClose: () => void leavePreview(), active: !!p, address: previewAddress.value });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.defaultPrevented) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (target.closest(OWN_ARROWS) || (target !== document.body && target.closest('[role="dialog"]') !== root.current)) return;
      void stepFromPreview(e.key === 'ArrowRight' ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const item = p?.items[p.index];
  if (!p || !item) return null;
  const stored = 'fileId' in item ? item : undefined;
  const many = p.items.length > 1;
  const Stored = filePreview.Component;
  return (
    <div class="backdrop fixed inset-0 z-[35] flex md:p-6" onMouseDown={(e) => e.target === e.currentTarget && void leavePreview()}>
      <div
        ref={root}
        role="dialog"
        aria-modal="true"
        aria-label={t('preview.label')}
        class="veil motion-preview flex min-h-0 min-w-0 flex-1 flex-col pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] md:rounded-[22px] md:border md:border-line-strong md:p-0 md:shadow-float"
      >
        <div class="flex min-h-12 items-center gap-1 px-2 pt-1.5 sm:px-3">
          <div ref={setTitle} class="flex min-w-0 flex-1 items-center gap-1.5" />
          <div ref={setActions} class="flex shrink-0 items-center gap-1" />
          <IconButton label={t('preview.close')} onClick={() => void leavePreview()} data-dialog-close>
            <Icon name="x" />
          </IconButton>
        </div>
        {/* Where it is and its place in the set: every stored file has a folder; an image a message holds shows alone */}
        <div class={cx('flex min-h-9 items-center gap-2 px-2 sm:px-3', !stored && !many && 'hidden')}>
          <div ref={setPlace} class="flex min-w-0 flex-1 items-center gap-1" />
          {many && (
            <div class="flex shrink-0 items-center gap-0.5 text-xs text-muted tabular-nums">
              <IconButton class="p-1.5!" label={t('preview.prev')} onClick={() => void stepFromPreview(-1)}>
                <Icon name="chevron-left" class="size-4" />
              </IconButton>
              {t('preview.at', { n: formatNumber(p.index + 1), total: formatNumber(p.items.length) })}
              <IconButton class="p-1.5!" label={t('preview.next')} onClick={() => void stepFromPreview(1)}>
                <Icon name="chevron-right" class="size-4" />
              </IconButton>
            </div>
          )}
        </div>
        <Slots.Provider value={title && actions && place ? { title, actions, place } : null}>
          {/* Each item drawn afresh: nothing one was doing (an edit, an instruction typed) carries over to the next */}
          {'fileId' in item ? Stored && <Stored key={item.fileId} id={item.fileId} /> : <Held key={item.src} image={item} />}
        </Slots.Provider>
      </div>
    </div>
  );
}
