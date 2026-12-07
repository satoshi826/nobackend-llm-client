// Placeholders of the app's own screens that load their code when first opened (components/lazy.tsx): each is shaped
// like its screen, so the screen that takes its place moves nothing (docs/design-system.md §2)
import { lightbox } from '../state/media';
import { modal, settingsTab } from '../state/ui';
import { Bone, DialogPlaceholder, Placeholder, useMediaQuery } from './ui';
import { useRef } from 'preact/hooks';
import { useDialog } from './dialog';
import { t } from './messages';
import { t as tm } from './media/messages';

const closeModal = () => (modal.value = null);

/** A group of settings: its heading, and a card of `rows` settings (a name and a hint on the left, a control on the right) */
export function SettingsGroupPlaceholder({ rows = 3 }: { rows?: number }) {
  return (
    <section>
      <Bone class="mx-1 h-4 w-32" />
      <div class="mt-2.5 divide-y divide-line rounded-2xl border border-line bg-glass">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} class="flex items-center justify-between gap-4 px-4 py-3">
            <div class="min-w-0 flex-1">
              <Bone class="h-3.5 w-2/5" />
              <Bone class="mt-2 h-3 w-3/4" />
            </div>
            <Bone class="h-6 w-11 shrink-0 rounded-full" />
          </div>
        ))}
      </div>
    </section>
  );
}

/** A settings tab's page while its code loads: two groups */
export function SettingsPanelPlaceholder() {
  return (
    <Placeholder class="space-y-8">
      <SettingsGroupPlaceholder />
      <SettingsGroupPlaceholder rows={2} />
    </Placeholder>
  );
}

/** Below Tailwind's sm, where the settings fill the screen and open on the list of their tabs (SettingsModal) */
const PHONE = '(max-width: 639.98px)';

/** The settings while their code loads: the tabs beside a tab's page; on a phone, the list of the tabs or a tab's page */
export function SettingsPlaceholder() {
  const phone = useMediaQuery(PHONE);
  return (
    <DialogPlaceholder title={t('settings.title')} onClose={closeModal} wide fixed fullOnPhone>
      {!phone && (
        <div class="w-56 shrink-0 space-y-1 border-r border-line p-2">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} class="flex items-center gap-2.5 px-3 py-2">
              <Bone class="size-4 shrink-0" />
              <Bone class="h-3.5 w-24" />
            </div>
          ))}
        </div>
      )}
      <div class="min-h-0 flex-1 space-y-8 overflow-hidden p-5">
        {phone && !settingsTab.value ? (
          <SettingsGroupPlaceholder rows={8} />
        ) : (
          <>
            <SettingsGroupPlaceholder />
            <SettingsGroupPlaceholder rows={2} />
          </>
        )}
      </div>
    </DialogPlaceholder>
  );
}

/** The model picker while its code loads: its search, its filters, and rows of models */
export function ModelPickerPlaceholder() {
  return (
    <DialogPlaceholder title={t('picker.title')} onClose={closeModal} fixed fullOnPhone>
      <div class="min-h-0 flex-1 space-y-3 overflow-hidden p-5">
        <div class="flex gap-2">
          <Bone class="h-7 w-24 rounded-full" />
          <Bone class="h-7 w-20 rounded-full" />
          <Bone class="h-7 w-28 rounded-full" />
        </div>
        <Bone class="h-9 w-full rounded-xl" />
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} class="flex items-center gap-3 px-1 py-2">
            <div class="min-w-0 flex-1">
              <Bone class="h-3.5 w-1/2" />
              <Bone class="mt-2 h-3 w-1/3" />
            </div>
            <Bone class="h-3 w-12 shrink-0" />
          </div>
        ))}
      </div>
    </DialogPlaceholder>
  );
}

/** The image viewer while its code loads: its dark page, its bar, and a picture */
export function ViewerPlaceholder() {
  const ref = useRef<HTMLDivElement>(null);
  const close = () => (lightbox.value = null);
  useDialog(ref, { onClose: close });
  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label={tm('viewer.label')}
      tabIndex={-1}
      class="fixed inset-0 z-[70] flex flex-col bg-canvas/95 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] backdrop-blur-md"
      onMouseDown={close}
    >
      <Placeholder class="flex min-h-0 flex-1 flex-col">
        <div class="flex h-12 items-center gap-2 px-3">
          <Bone class="size-4" />
          <Bone class="h-3.5 w-40" />
        </div>
        <div class="grid min-h-0 flex-1 place-items-center p-2">
          <PicturePlaceholder />
        </div>
      </Placeholder>
    </div>
  );
}

/** A picture of the viewer whose bytes are being read: as wide as most pictures show */
export function PicturePlaceholder() {
  return <Bone class="aspect-[4/3] w-[min(80vw,40rem)] max-w-full rounded-xl" />;
}
