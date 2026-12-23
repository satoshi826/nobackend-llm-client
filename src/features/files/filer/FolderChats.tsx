// The chats working in the open folder, in the bar before its sort: the latest few, and all of them in the conversation
// chooser; on a phone, a single chat itself, or one chip with their number that opens the chooser. Drawn from the
// conversations in memory, so it shows with the folder, before its entries
import { useState } from 'preact/hooks';
import { currentId, openConversation } from '../../../state/screen/open';
import { formatNumber } from '../../../lib/i18n';
import { ConversationPicker } from '../../../components/ConversationPicker';
import { Chip, cx, Icon } from '../../../components/ui';
import { chatInFolder, chatsInFolder, openChat } from '../state';
import { t } from '../messages';

/** Chats shown before "All" */
const LATEST = 3;

/** The chats of the folder at `path` ('a/b/') */
export function FolderChats({ path }: { path: string }) {
  const chats = chatsInFolder(path, currentId.value);
  const [all, setAll] = useState(false);
  if (!chats.length) return null;
  // The folder opens on a press of its card: the second press of a double click is not a press on these
  const press = (run: () => void) => (e: MouseEvent) => e.detail < 2 && run();
  const many = chats.length > LATEST;
  const one = chats.length === 1;
  return (
    <>
      <ul class="flex min-w-0 items-center gap-1.5" aria-label={t('folder.chats')}>
        {chats.slice(0, LATEST).map((c) => (
          <li key={c.id} class={cx('max-w-48 min-w-0', !one && 'hidden sm:block')}>
            <Chip class="max-w-full" onClick={press(() => openChat(() => openConversation(c.id)))}>
              <Icon name={c.temporary ? 'ghost' : 'chat'} class="size-3.5 shrink-0" />
              <span class="truncate">{c.title}</span>
            </Chip>
          </li>
        ))}
        {/* Every one of them: beside the latest when there are more; on a phone, in place of two or more */}
        {!one && (
          <li class={many ? undefined : 'sm:hidden'}>
            <Chip aria-haspopup="dialog" onClick={press(() => setAll(true))}>
              {/* On a phone its name says what the number counts; elsewhere the chips beside it do */}
              <span class="inline-flex items-center gap-1 sm:hidden" data-tip={t('folder.chatsCount', { n: formatNumber(chats.length) })}>
                <Icon name="chat" class="size-3.5 shrink-0" />
                <span class="sr-only">{t('folder.chats')}</span>
                <span class="tabular-nums">{formatNumber(chats.length)}</span>
              </span>
              <span class="hidden sm:inline">{t('folder.allChats', { n: formatNumber(chats.length) })}</span>
            </Chip>
          </li>
        )}
      </ul>
      {all && (
        <ConversationPicker
          title={t('folder.chats')}
          among={chats}
          onPick={(id) => openChat(() => (id ? openConversation(id) : chatInFolder(path)))}
          onClose={() => setAll(false)}
        />
      )}
    </>
  );
}
