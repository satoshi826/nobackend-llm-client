// The chats working in the open folder, above its entries: a new chat in it first (as its menu's "Chat in this
// folder"), then the latest few, and all of them in the conversation chooser. Drawn from the conversations in memory, so
// it shows with the folder, before its entries
import { useState } from 'preact/hooks';
import { openConversation } from '../../../state/conversations';
import { formatNumber } from '../../../lib/i18n';
import { ConversationPicker } from '../../../components/ConversationPicker';
import { Chip, Icon } from '../../../components/ui';
import { chatInFolder, chatsInFolder } from '../state';
import { t } from '../messages';

/** Chats shown before "All" */
const LATEST = 3;

/** The chats of the folder at `path` ('a/b/') */
export function FolderChats({ path }: { path: string }) {
  const chats = chatsInFolder(path);
  const [all, setAll] = useState(false);
  // The folder opens on a press of its card, where these then stand: the second press of a double click on the card
  // is not a press on them
  const press = (run: () => void) => (e: MouseEvent) => e.detail < 2 && run();
  return (
    <section class="mb-3" aria-labelledby="folder-chats">
      <h2 id="folder-chats" class="mb-1.5 px-1 text-xs text-faint">
        {t('folder.chats')}
      </h2>
      <ul class="flex flex-wrap gap-1.5">
        <li>
          <Chip onClick={press(() => void chatInFolder(path))}>
            <Icon name="plus" class="size-3.5 shrink-0" />
            {t('folder.newChat')}
          </Chip>
        </li>
        {chats.slice(0, LATEST).map((c) => (
          <li key={c.id} class="max-w-64 min-w-0">
            <Chip class="max-w-full" onClick={press(() => void openConversation(c.id))}>
              <Icon name={c.temporary ? 'ghost' : 'chat'} class="size-3.5 shrink-0" />
              <span class="truncate">{c.title}</span>
            </Chip>
          </li>
        ))}
        {chats.length > LATEST && (
          <li>
            <Chip aria-haspopup="dialog" onClick={press(() => setAll(true))}>
              {t('folder.allChats', { n: formatNumber(chats.length) })}
            </Chip>
          </li>
        )}
      </ul>
      {all && (
        <ConversationPicker
          title={t('folder.chats')}
          among={chats}
          onPick={(id) => void (id ? openConversation(id) : chatInFolder(path))}
          onClose={() => setAll(false)}
        />
      )}
    </section>
  );
}
