// The conversation's working folder in the chat header: a chip with its path, which opens it in the Files tab (and,
// before the new chat is sent, a mark that takes it off), and the mark of its AGENTS.md when that is sent as
// instructions; for a chat with none (yet, or since its folder was deleted), a control that opens the chooser of a
// folder to give it, or a new one to make. A temporary chat shows only a folder its model made: it is never given an
// existing one
import { createPortal } from 'preact/compat';
import { useState } from 'preact/hooks';
import type { Conversation } from '../../../lib/db/schema';
import { lazyComponent } from '../../../components/lazy';
import { Bone, Button, DialogPlaceholder, Icon, IconButton } from '../../../components/ui';
import { atPath } from '../../../lib/db/catalog';
import { AGENTS_MD } from '../../../lib/model-path';
import { baseName } from '../../../lib/paths';
import { currentInstructions } from '../../../state/screen/context';
import { openBeside } from '../../../components/preview/unsaved';
import { dropWorkDir, giveWorkDir, openFolder, shownWorkDir, unsent, workDirChoices } from '../state';
import { t } from '../messages';

/** Whether the header shows the conversation's working folder control */
export const showsWorkDir = (conv: Conversation): boolean => !conv.temporary || shownWorkDir(conv)?.kind === 'folder';

// On a phone a folder or the deletion of one stands in the title's place, at the title's size
const CONTROL = 'h-8 min-w-0 font-normal text-muted hover:text-ink md:text-xs';

export function WorkDirControl({ conv }: { conv: Conversation }) {
  const [choosing, setChoosing] = useState(false);
  const shown = shownWorkDir(conv);
  if (!shown) return null;
  if (shown.kind === 'folder') return <Folder conv={conv} path={shown.path} />;
  if (conv.temporary) return null;
  const deleted = shown.kind === 'deleted';
  return (
    <>
      {/* A deleted folder is told in the title's place; with none yet, a mark beside the title offers one (what it does
          in its tooltip and accessible name) */}
      <Button
        class={CONTROL}
        data-names={deleted || undefined}
        aria-haspopup="dialog"
        data-workdir-choose
        title={deleted ? t('workDir.deletedTitle') : t('workDir.noneTitle')}
        onClick={() => setChoosing(true)}
      >
        <Icon name={deleted ? 'folder' : 'folder-plus'} class="size-3.5 shrink-0" />
        <span class={deleted ? 'truncate' : 'sr-only'}>{deleted ? t('workDir.deleted') : t('workDir.choose')}</span>
      </Button>
      {choosing && <FolderChooser conv={conv} onClose={() => setChoosing(false)} />}
    </>
  );
}

/** The working folder ('a/b/'), and its AGENTS.md while that is sent with this chat's replies */
function Folder({ conv, path }: { conv: Conversation; path: string }) {
  const name = path.slice(0, -1);
  const agents = currentInstructions.value.folder ? atPath(path + AGENTS_MD) : undefined;
  const removable = unsent(conv);
  // Focus goes on to the control that chooses another, which takes the chip's place
  const drop = (mark: HTMLElement) => {
    const header = mark.closest('header');
    if (dropWorkDir(conv)) requestAnimationFrame(() => header?.querySelector<HTMLElement>('[data-workdir-choose]')?.focus());
  };
  return (
    <>
      {/* A chip, as a browser tab: before the new chat is sent, with the mark that takes the folder off inside it */}
      <span class={`inline-flex h-8 min-w-0 items-center rounded-[10px] border border-line bg-glass${removable ? ' pr-1' : ''}`}>
        <Button class={`${CONTROL} h-full!`} data-names title={t('workDir.title')} aria-label={t('workDir.label', { name })} onClick={() => openFolder(path)}>
          <Icon name="folder" class="size-3.5 shrink-0" />
          <span class="truncate">{name}</span>
        </Button>
        {removable && (
          <IconButton class="size-6 shrink-0 rounded-md! p-0! text-muted hover:text-ink" label={t('workDir.remove')} title={t('workDir.removeTitle')} onClick={(e) => drop(e.currentTarget)}>
            <Icon name="x" class="size-3" />
          </IconButton>
        )}
      </span>
      {agents && (
        <Button class={CONTROL} title={t('workDir.agentsTitle')} aria-label={t('workDir.agentsLabel')} onClick={() => void openBeside(agents.id)}>
          <Icon name="book" class="size-3.5 shrink-0" />
          {/* Its name where there is room; on a phone the mark alone */}
          <span class="hidden md:inline">{AGENTS_MD}</span>
        </Button>
      )}
    </>
  );
}

const FolderBrowser = lazyComponent(() => import('./FolderBrowser').then((m) => m.FolderBrowser), { placeholder: FolderBrowserPlaceholder, overlay: true });

/** The folder browser while its code loads: the search, and folders two to a row */
function FolderBrowserPlaceholder({ title, onClose }: { title: string; onClose(): void }) {
  return createPortal(
    <DialogPlaceholder title={title} onClose={onClose} fixed>
      <div class="min-h-0 flex-1 overflow-hidden p-5">
        <Bone class="h-9 w-full rounded-xl" />
        <div class="mt-4 grid grid-cols-2 gap-2">
          {Array.from({ length: 8 }, (_, i) => (
            <Bone key={i} class="h-10 rounded-xl" />
          ))}
        </div>
      </div>
    </DialogPlaceholder>,
    document.body
  );
}

/** Folders used last that the choice starts with */
const RECENT = 4;

/**
 * Choosing the working folder of a chat that has none. A choice is the chat's; the chooser closes, and the chat stays
 * where it is (a new chat not saved yet keeps its draft)
 */
export function FolderChooser({ conv, onClose }: { conv: Conversation; onClose(): void }) {
  return (
    <FolderBrowser
      title={t('workDir.choose')}
      recent={workDirChoices.value.slice(0, RECENT).map((f) => f.path)}
      none={t('browse.none')}
      take={(folder) => (folder ? t('browse.use', { name: baseName(folder.slice(0, -1)) }) : undefined)}
      onPick={(folder) => {
        onClose();
        void giveWorkDir(conv, folder);
      }}
      onClose={onClose}
    />
  );
}
