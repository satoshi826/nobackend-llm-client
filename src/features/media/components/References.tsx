// Image mode's reference images: the button that attaches them (where attaching is in a chat), their thumbnails above
// the text with the role each is used in, why the model cannot use them, and the ones a request was made from
import { useRef, useState } from 'preact/hooks';
import type { ImageReference } from '../records';
import { FilePicker } from '../../../components/FilePicker';
import { MenuItem, Popover } from '../../../components/menu';
import { MediaThumb } from '../../../components/media/Thumb';
import { useImageUrl } from '../../../components/media/urls';
import { Button, Icon, cx } from '../../../components/ui';
import { lightbox } from '../../../state/media';
import { formatNumber } from '../../../lib/i18n';
import { referenceMax, referenceRole } from '../image/providers/common';
import { currentImageModel } from '../image/models';
import { addReferenceFiles, addReferences, modeReferences, modeReferencesFor, removeReferences } from '../image/references';
import { t as ti } from '../image/messages';
import { ModeNotice } from './Mode';

/** What a reference is used as: the style, the source (a model that takes one), else its number in the prompt */
function roleLabel(role: ImageReference['role'] | undefined, i: number, max: number): string {
  if (role === 'style') return ti('ref.style');
  return max === 1 && i === 0 ? ti('ref.source') : ti('ref.n', { n: formatNumber(i + 1) });
}

const openViewer = (ids: string[], index: number) => (lightbox.value = { items: ids.map((fileId) => ({ fileId })), index });

/** Inside the box where attaching is in a chat: attach reference images from the device or from the saved images */
export function ReferenceButton() {
  const [menu, setMenu] = useState(false);
  const [picker, setPicker] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const refs = modeReferences.value;
  const n = refs.length;
  return (
    <div class="relative shrink-0" ref={wrap}>
      <Button
        aria-haspopup="menu"
        aria-expanded={menu}
        aria-label={n ? ti('ref.buttonCount', { n: formatNumber(n) }) : ti('ref.button')}
        title={ti('ref.title')}
        class={cx('relative rounded-full! p-2! text-muted hover:text-ink', n > 0 && 'text-ink-strong')}
        onClick={() => setMenu(!menu)}
      >
        <Icon name="image" class="size-4" />
        {n > 0 && <span class="absolute -top-0.5 -right-0.5 grid size-4 place-items-center rounded-full bg-accent text-[11px] font-semibold text-accent-ink tabular-nums">{n}</span>}
      </Button>
      {menu && (
        <Popover anchor={wrap.current} onClose={() => setMenu(false)} label={ti('ref.button')} class="w-56">
          <MenuItem
            icon={<Icon name="upload" class="mt-0.5 size-4 shrink-0" />}
            onSelect={() => {
              setMenu(false);
              input.current?.click();
            }}
          >
            {ti('ref.fromDevice')}
          </MenuItem>
          <MenuItem
            icon={<Icon name="files" class="mt-0.5 size-4 shrink-0" />}
            onSelect={() => {
              setMenu(false);
              setPicker(true);
            }}
          >
            {ti('ref.fromSaved')}
          </MenuItem>
        </Popover>
      )}
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple
        class="hidden"
        onChange={(e) => {
          const el = e.target as HTMLInputElement;
          const files = [...(el.files ?? [])].filter((f) => f.type.startsWith('image/'));
          el.value = '';
          if (files.length) void addReferenceFiles(files);
        }}
      />
      {picker && (
        <FilePicker
          title={ti('ref.pickerTitle')}
          empty={ti('ref.pickerEmpty')}
          kind="image"
          picked={new Set(refs.map((r) => r.fileId))}
          onPick={(f) => addReferences([{ fileId: f.id, name: f.path }])}
          onClose={() => setPicker(false)}
        />
      )}
    </div>
  );
}

/**
 * Above the text: the reference images attached, each labelled with what the model uses it as. Those the model cannot
 * use stay (to be taken off), faded, with the reason; the notice says what to do, and takes them off
 */
export function ReferenceStrip() {
  const refs = modeReferences.value;
  const m = currentImageModel.value;
  const { trouble } = modeReferencesFor(m);
  const max = referenceMax(m);
  const role = referenceRole(m);
  const unusable = refs.slice(max).map((r) => r.fileId);
  return (
    <>
      {trouble && (
        <ModeNotice
          text={!refs.length ? ti('ref.noticeNeeds') : max ? ti('ref.noticeTooMany', { n: formatNumber(max) }) : ti('ref.noticeNone')}
          action={refs.length ? { label: ti('ref.removeUnusable'), icon: 'x', run: () => removeReferences(unusable) } : undefined}
        />
      )}
      {refs.length > 0 && (
        <ul class="flex flex-wrap gap-2 px-3 pt-2.5" aria-label={ti('ref.button')}>
          {refs.map((r, i) => {
            const label = roleLabel(role, i, max);
            const name = r.name ?? label;
            const usable = i < max;
            return (
              <li key={r.fileId} class="relative w-14">
                <span class={cx('block transition-opacity', !usable && 'opacity-40')} data-tip={usable ? name : `${name}\n${trouble?.message ?? ''}`}>
                  <MediaThumb fileId={r.fileId} alt={ti('ref.made', { label, name })} class="block size-14" onOpen={() => openViewer(refs.map((x) => x.fileId), i)} />
                </span>
                <button
                  type="button"
                  class="absolute -top-1.5 -right-1.5 grid size-6 place-items-center rounded-full border border-line bg-[color-mix(in_srgb,var(--bg)_80%,transparent)] text-muted hover:text-ink"
                  aria-label={ti('ref.remove', { name })}
                  data-tip={ti('ref.remove', { name })}
                  onClick={() => removeReferences([r.fileId])}
                >
                  <Icon name="x" class="size-3" />
                </button>
                <span class={cx('mt-0.5 block truncate text-center text-[11px] leading-4', usable ? 'text-muted' : 'text-faint')}>{label}</span>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/** One reference of a request: its thumbnail (opening the viewer), or a frame saying it was deleted */
function RequestThumb({ fileId, label, open }: { fileId: string; label: string; open(): void }) {
  const url = useImageUrl(fileId, 'thumb');
  return (
    <span class="block w-10">
      {url === null ? (
        <span class="grid size-10 place-items-center rounded-lg border border-dashed border-line text-center text-[11px] leading-3 text-faint">{ti('ref.deleted')}</span>
      ) : (
        <button type="button" class="group relative block size-10 overflow-hidden rounded-lg bg-glass-strong" aria-label={label} data-tip={label} onClick={open}>
          {url && <img src={url} alt="" class="h-full w-full object-cover transition group-hover:scale-[1.02]" />}
        </button>
      )}
      <span class="mt-0.5 block truncate text-center text-[11px] leading-4 text-muted">{label}</span>
    </span>
  );
}

/**
 * The reference images of a request (under its label, on generate_image's card): each one with what it was used as.
 * max: how many its model takes, when known (one is its source)
 */
export function RequestReferences({ refs, max = refs.length, align = 'end' }: { refs: ImageReference[]; max?: number; align?: 'start' | 'end' }) {
  const ids = refs.map((r) => r.fileId);
  return (
    <div class={cx('flex flex-wrap gap-1.5', align === 'end' ? 'mb-1.5 justify-end' : 'mt-0.5')}>
      {refs.map((r, i) => (
        <RequestThumb key={r.fileId} fileId={r.fileId} label={roleLabel(r.role, i, max)} open={() => openViewer(ids, i)} />
      ))}
    </div>
  );
}
