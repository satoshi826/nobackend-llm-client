import type { ComponentChildren } from 'preact';
import { useRef } from 'preact/hooks';
import { useBackLayer, useDialog, useLayerMotion } from '../dialog';
import { t } from '../messages';
import { IconButton } from './buttons';
import { cx } from './cx';
import { useFocusWhen } from './hooks';
import { Icon } from './icons';
import { ScrollArea } from './lists';
import { Placeholder } from './placeholder';

type Size = { wide?: boolean; fixed?: boolean; fullOnPhone?: boolean };

/** The dialog's own box, the same for a dialog and its placeholder */
const frame = ({ wide, fixed, fullOnPhone }: Size) =>
  cx(
    'frosted flex w-full flex-col sm:max-h-[92dvh] sm:rounded-[22px]',
    fullOnPhone ? 'max-h-dvh rounded-none border-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:border sm:pt-0 sm:pb-0' : 'max-h-[92dvh] rounded-t-[22px]',
    wide ? 'sm:max-w-3xl lg:max-w-4xl' : 'sm:max-w-lg',
    // Height (one place, so the classes never compete): fixed keeps it whatever the content; otherwise it follows the content
    fixed ? (fullOnPhone ? 'h-dvh' : 'h-[92dvh]') + ' sm:h-[min(44rem,92dvh)]' : fullOnPhone && 'h-dvh sm:h-auto'
  );

/** The backdrop that dims the page under a dialog, the same for a dialog and its placeholder */
const BACKDROP = 'backdrop fixed inset-0 z-40 flex items-end justify-center sm:items-center sm:p-4';

/**
 * fixed: a fixed size (the same for every content, so switching what is inside causes no layout shift).
 * bare: the content lays itself out (no padding, no scroll area of the modal's own).
 * fullOnPhone: full screen on phones (large dialogs such as settings and the model picker); a centred window from sm up.
 * page: a page below the dialog's first screen (settings on a phone): the header shows its title after a back button,
 * and the dialog keeps its own name. The back button takes the focus as it appears, since the page replaced what had it.
 * The page is a layer over the dialog: Back returns to the first screen before it closes the dialog.
 */
export function Modal({
  title,
  onClose,
  children,
  wide,
  fixed,
  bare,
  fullOnPhone,
  page
}: {
  title: string;
  onClose(): void;
  children: ComponentChildren;
  wide?: boolean;
  fixed?: boolean;
  bare?: boolean;
  fullOnPhone?: boolean;
  page?: { title: string; backLabel: string; onBack(): void };
}) {
  const ref = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const back = useFocusWhen<HTMLButtonElement>(!!page);
  useDialog(ref, { onClose });
  const motion = useLayerMotion(ref, 'sheet', 'dialog');
  useBackLayer(!!page, () => page?.onBack());
  return (
    <div class={BACKDROP} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        class={cx(frame({ wide, fixed, fullOnPhone }), motion)}
      >
        <div class="flex items-center justify-between gap-2 border-b border-line px-5 py-3">
          {page ? (
            <div class="flex min-w-0 items-center gap-1">
              <IconButton ref={back} class="-ml-2" onClick={page.onBack} label={page.backLabel}>
                <Icon name="chevron-left" />
              </IconButton>
              <h2 class="font-semibold text-ink-strong">{page.title}</h2>
            </div>
          ) : (
            <h2 class="font-semibold text-ink-strong">{title}</h2>
          )}
          <IconButton onClick={onClose} label={t('ui.close')} data-dialog-close>
            <Icon name="x" />
          </IconButton>
        </div>
        {bare ? (
          <div class="flex min-h-0 flex-1 flex-col">{children}</div>
        ) : (
          // What is drawn inside measures "near the screen" against the dialog's own scrolling (long lists, thumbnails)
          <ScrollArea.Provider value={body}>
            <div ref={body} class="scroll-thin min-h-0 flex-1 overflow-y-auto p-5">
              {children}
            </div>
          </ScrollArea.Provider>
        )}
      </div>
    </div>
  );
}

/**
 * A dialog of this size while what it shows is on its way: its box with its title, and `children` (Bones) shaped like
 * its content. Pressing on the backdrop or Esc closes it as the dialog would
 */
export function DialogPlaceholder({ title, onClose, children, ...size }: Size & { title: string; onClose(): void; children: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null);
  useDialog(ref, { onClose });
  const motion = useLayerMotion(ref, 'sheet', 'dialog');
  return (
    <div class={BACKDROP} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} class={cx(frame(size), motion)}>
        <div class="flex items-center justify-between gap-2 border-b border-line px-5 py-3">
          <h2 class="font-semibold text-ink-strong">{title}</h2>
          <IconButton onClick={onClose} label={t('ui.close')} data-dialog-close>
            <Icon name="x" />
          </IconButton>
        </div>
        <Placeholder class="flex min-h-0 flex-1">{children}</Placeholder>
      </div>
    </div>
  );
}

