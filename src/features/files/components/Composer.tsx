// Input box pieces: the attach button (device / saved files), the list of attached files, and choosing a new chat's
// working folder from its empty screen
import { useEffect, useRef, useState } from 'preact/hooks';
import { computed, signal } from '@preact/signals';
import type { Conversation } from '../../../lib/db/schema';
import type { NewChatEntry } from '../../../components/extensions';
import { Button, Icon, Modal, Spinner, cx } from '../../../components/ui';
import { MenuItem, Popover } from '../../../components/menu';
import { FilePicker } from '../../../components/FilePicker';
import { ATTACH_INLINE_CHARS, attachExisting, chatInFolder, detach, openFolder, shownWorkDir, uploadFiles, workDirChoices } from '../state';
import { currentDraft } from '../../../state/conversations';
import { FolderChoice } from '../filer/dialogs';
import { currentInstructions } from '../../../state/instructions';
import { openPreview } from '../../../state/preview';
import { atPath } from '../../../lib/db/catalog';
import { AGENTS_MD } from '../../../lib/model-path';
import { MediaImage } from '../../../components/media/Thumb';
import { modelOf } from '../../../state/models';
import { formatBytes } from '../../../lib/i18n';
import { formatNumber } from '../../../lib/i18n';
import { t } from '../messages';

/** The files attached in the open conversation's input box: the same list while only its text changes */
const attached = computed(() => currentDraft.value.attachments);

/** The attach menu is open (its button, or the way in on a new chat's empty screen, opens it) */
const attachMenu = signal(false);
const setMenu = (open: boolean) => (attachMenu.value = open);

/** On a new chat's empty screen: the attach menu of the input box */
export const attachEntry: NewChatEntry = { icon: 'paperclip', label: () => t('attach.entry'), run: () => setMenu(true) };

/** The Files tab's folders, to start the chat in one as their menu's "Chat in this folder" does */
function WorkDirDialog({ onClose }: { onClose(): void }) {
  return (
    <Modal title={t('workDir.choose')} onClose={onClose}>
      <p class="mb-3 text-sm text-muted">{t('workDir.chooseNote')}</p>
      <ul class="space-y-0.5">
        {workDirChoices.value.map((f) => (
          <FolderChoice
            key={f}
            folder={f}
            onPick={(folder) => {
              onClose();
              void chatInFolder(folder);
            }}
          />
        ))}
      </ul>
    </Modal>
  );
}

/** On a new chat's empty screen: a folder to work in, while there is one and the chat has none (never a temporary chat) */
export const workDirEntry: NewChatEntry = {
  icon: 'folder',
  label: () => t('workDir.choose'),
  shown: (conv) => !conv.temporary && !shownWorkDir(conv) && workDirChoices.value.length > 0,
  Dialog: WorkDirDialog
};

export function AttachButton({ conv }: { conv: Conversation }) {
  const menu = attachMenu.value;
  const [picker, setPicker] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const n = attached.value.length;
  // Not open again when the button comes back (a mode gave the input box back)
  useEffect(() => () => setMenu(false), []);
  return (
    <div class="relative" ref={wrap}>
      <Button
        aria-haspopup="menu"
        aria-expanded={menu}
        aria-label={n ? t('attach.buttonCount', { n }) : t('attach.button')}
        title={t('attach.title')}
        class={cx('relative rounded-full! p-2! text-muted hover:text-ink', n > 0 && 'text-ink-strong')}
        onClick={() => setMenu(!menu)}
      >
        <Icon name="paperclip" class="size-4" />
        {n > 0 && (
          <span class="absolute -top-0.5 -right-0.5 grid size-4 place-items-center rounded-full bg-accent text-[11px] font-semibold text-accent-ink tabular-nums">{n}</span>
        )}
      </Button>
      {menu && (
        <Popover anchor={wrap.current} onClose={() => setMenu(false)} label={t('attach.title')} class="w-56">
          <MenuItem
            icon={<Icon name="upload" class="mt-0.5 size-4 shrink-0" />}
            onSelect={() => {
              setMenu(false);
              input.current?.click();
            }}
          >
            {t('attach.fromDevice')}
          </MenuItem>
          <MenuItem
            icon={<Icon name="files" class="mt-0.5 size-4 shrink-0" />}
            onSelect={() => {
              setMenu(false);
              setPicker(true);
            }}
          >
            {t('attach.fromSaved')}
          </MenuItem>
        </Popover>
      )}
      <input
        ref={input}
        type="file"
        multiple
        class="hidden"
        onChange={(e) => {
          const el = e.target as HTMLInputElement;
          const files = [...(el.files ?? [])];
          el.value = '';
          if (files.length) void uploadFiles(files, conv);
        }}
      />
      {picker && (
        <FilePicker
          title={t('picker.title')}
          empty={t('picker.empty')}
          picked={new Set(attached.value.map((a) => a.fileId))}
          onPick={(f) => void attachExisting([f], conv)}
          onClose={() => setPicker(false)}
        />
      )}
    </div>
  );
}

/** Above the text area: the conversation's working folder, and the attached files */
export function AttachmentChips({ conv }: { conv: Conversation }) {
  const list = attached.value;
  const sees = !!modelOf(conv.providerId, conv.modelId)?.capabilities.vision;
  const dir = shownWorkDir(conv);
  // The folder's AGENTS.md, when it is sent with this chat's replies
  const agents = dir && currentInstructions.value.folder ? atPath(dir + AGENTS_MD) : undefined;
  if (!list.length && !dir) return null;
  return (
    <div class="flex flex-wrap gap-1 px-3 pt-2.5">
      {dir && (
        <button
          type="button"
          class="inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs text-muted hover:bg-glass-strong hover:text-ink"
          data-tip={t('workDir.title')}
          aria-label={t('workDir.label', { name: dir })}
          onClick={() => openFolder(dir)}
        >
          <Icon name="folder" class="size-3 shrink-0" />
          <span class="truncate">{dir}</span>
        </button>
      )}
      {agents && (
        <button
          type="button"
          class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs text-muted hover:bg-glass-strong hover:text-ink"
          data-tip={t('workDir.agentsTitle')}
          aria-label={t('workDir.agentsLabel')}
          onClick={() => openPreview([{ fileId: agents.id }])}
        >
          <Icon name="book" class="size-3 shrink-0" />
          {AGENTS_MD}
        </button>
      )}
      {list.map((a) => {
        const image = !!a.mime?.startsWith('image/');
        // An image a model that cannot see gets only by its name, type and size
        const unseen = image && !sees;
        return (
        <span
          key={a.fileId}
          class={cx('inline-flex max-w-full items-center gap-1 rounded-full border border-line bg-glass-strong py-0.5 pr-1 pl-2 text-xs text-ink', unseen && 'text-muted opacity-70')}
          data-tip={unseen ? t('attach.unseen') : a.long ? t('attach.long', { n: formatNumber(ATTACH_INLINE_CHARS) }) : undefined}
        >
          {a.reading ? (
            <Spinner class="size-3" />
          ) : image ? (
            <span class="relative -my-0.5 -ml-1 size-5 shrink-0 overflow-hidden rounded-full bg-glass">
              <MediaImage fileId={a.fileId} alt="" />
            </span>
          ) : (
            <Icon name="paperclip" class="size-3" />
          )}
          <span class="truncate">{a.name}</span>
          {a.bytes !== undefined && <span class="shrink-0 whitespace-nowrap text-muted tabular-nums">{formatBytes(a.bytes)}</span>}
          <button type="button" aria-label={t('attach.remove', { name: a.name })} data-tip={t('attach.remove', { name: a.name })} class="grid size-6 shrink-0 place-items-center rounded-full hover:bg-glass-strong" onClick={() => detach(conv, a.fileId)}>
            <Icon name="x" class="size-3" />
          </button>
        </span>
        );
      })}
    </div>
  );
}
