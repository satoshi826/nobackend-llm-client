// The conversation's working folder in the chat header: a chip with its path, which opens it in the Files tab (and,
// before the new chat is sent, a mark that takes it off), and the mark of its AGENTS.md when that is sent as
// instructions; for a chat with none (yet, or since its folder was deleted), a control that opens the chooser of a
// folder to give it, or a new one to make. A temporary chat shows only a folder its model made: it is never given an
// existing one
import { useContext, useState } from 'preact/hooks';
import type { Conversation } from '../../../lib/db/schema';
import { Chooser, ChooserList, ChooserRow } from '../../../components/Chooser';
import { Button, EmptyState, Icon, IconButton, MoreMark, ScrollArea, TextField, useBatches } from '../../../components/ui';
import { atPath } from '../../../lib/db/catalog';
import { AGENTS_MD } from '../../../lib/model-path';
import { pathKey } from '../../../lib/paths';
import { formatChanged } from '../../../lib/i18n';
import { currentInstructions } from '../../../state/instructions';
import { openPreview } from '../../../state/preview';
import { createFolder, dropWorkDir, giveWorkDir, openFolder, shownWorkDir, unsent, workDirChoices } from '../state';
import { t } from '../messages';
import { t as tc } from '../../../components/messages';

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
        <Button class={CONTROL} title={t('workDir.agentsTitle')} aria-label={t('workDir.agentsLabel')} onClick={() => openPreview([{ fileId: agents.id }])}>
          <Icon name="book" class="size-3.5 shrink-0" />
          {/* Its name where there is room; on a phone the mark alone */}
          <span class="hidden md:inline">{AGENTS_MD}</span>
        </Button>
      )}
    </>
  );
}

/** Folders drawn at first, and added as the list scrolls near its end */
const BATCH = 100;

/**
 * Choosing the working folder of a chat that has none: a new one first (made at the top of the Files tab), then the
 * Files tab's folders by their paths, the most recently used first. A choice is the chat's; the chooser closes, and the
 * chat stays where it is (a new chat not saved yet keeps its draft)
 */
export function FolderChooser({ conv, onClose }: { conv: Conversation; onClose(): void }) {
  const give = (path: string) => {
    onClose();
    void giveWorkDir(conv, path);
  };
  return (
    <Chooser
      title={t('workDir.choose')}
      search={{ label: t('workDir.search'), placeholder: t('workDir.search') }}
      onClose={onClose}
      rows={(q) => (
        <FolderRows
          query={q}
          onPick={give}
          onMake={async (name) => {
            // Refused as the Files tab refuses it (a name in use, or one a disk does not take), with its message
            const path = await createFolder('', name);
            if (path) give(path);
          }}
        />
      )}
    />
  );
}

function FolderRows({ query, onPick, onMake }: { query: string; onPick(path: string): void; onMake(name: string): Promise<void> }) {
  const q = pathKey(query.trim());
  const all = workDirChoices.value;
  const shown = q ? all.filter((f) => pathKey(f.path).includes(q)) : all;
  const area = useContext(ScrollArea)!;
  const batches = useBatches(shown.length, BATCH, area, [q]);
  return (
    <>
      <ChooserList>
        {/* Not filtered by the search: what is typed there is the new folder's name to start from */}
        <NewFolder initial={query.trim()} onMake={onMake} />
        {shown.slice(0, batches.limit).map((f) => (
          <ChooserRow key={f.path} icon="folder" label={f.path.slice(0, -1)} end={formatChanged(f.used)} onPick={() => onPick(f.path)} />
        ))}
      </ChooserList>
      <MoreMark batches={batches} />
      {!shown.length && q && <EmptyState icon="search">{tc('side.notFound')}</EmptyState>}
    </>
  );
}

/** "New folder": pressed, a field for its name in its place */
function NewFolder({ initial, onMake }: { initial: string; onMake(name: string): Promise<void> }) {
  const [name, setName] = useState<string | null>(null);
  if (name === null) return <ChooserRow icon="folder-plus" label={t('folder.new')} onPick={() => setName(initial)} />;
  return (
    <li>
      <form
        class="flex items-center gap-2 py-1 pl-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void onMake(name);
        }}
      >
        <Icon name="folder-plus" class="size-4 shrink-0 text-muted" />
        <TextField class="min-w-0 flex-1" value={name} autoFocus aria-label={t('folder.newLabel')} placeholder={t('folder.newLabel')} onInput={(e) => setName(e.currentTarget.value)} />
        <Button variant="primary" type="submit" disabled={!name.trim()}>
          {t('workDir.make')}
        </Button>
      </form>
    </li>
  );
}
