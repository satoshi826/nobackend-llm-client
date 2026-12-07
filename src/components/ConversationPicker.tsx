// Choosing a conversation to send something to (files from the Files tab, to attach): a new chat first, then the
// conversations, the most recently changed first, searched as the sidebar searches them. A temporary chat is listed
// only while it is the open one: the others are left behind. The list is drawn in batches as it scrolls (it may hold
// thousands)
import { useContext, useMemo, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { conversations, currentId } from '../state/conversations';
import { formatChanged } from '../lib/i18n';
import { matches, useConversationSearch } from './conversation-search';
import { EmptyState, Icon, Modal, MoreMark, ScrollArea, SearchField, cx, useBatches } from './ui';
import { t } from './messages';

const BATCH = 100;
const ROW = 'flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-glass';

/** A dialog over the screen; pressing a row picks it (null: a new chat) and closes the dialog */
export function ConversationPicker({ title, onPick, onClose }: { title: string; onPick(id: string | null): void; onClose(): void }) {
  return createPortal(
    <Modal fixed title={title} onClose={onClose}>
      <PickerList
        onPick={(id) => {
          onClose();
          onPick(id);
        }}
      />
    </Modal>,
    document.body
  );
}

function PickerList({ onPick }: { onPick(id: string | null): void }) {
  const [q, setQ] = useState('');
  const search = useConversationSearch(q);
  const all = conversations.value;
  const open = currentId.value;
  const shown = useMemo(() => all.filter((c) => (!c.temporary || c.id === open) && matches(search, c)).sort((a, b) => b.updatedAt - a.updatedAt), [all, open, search]);
  const area = useContext(ScrollArea)!;
  const batches = useBatches(shown.length, BATCH, area, [search.query]);
  return (
    <>
      <SearchField class="mb-3" placeholder={t('side.searchPlaceholder')} label={t('side.searchLabel')} value={q} onInput={setQ} />
      <ul class="space-y-1">
        {/* Not filtered by the search, as in the sidebar */}
        <li>
          <button type="button" class={ROW} onClick={() => onPick(null)}>
            <Icon name="plus" class="size-4 shrink-0 text-muted" />
            <span class="min-w-0 flex-1 truncate">{t('side.newChat')}</span>
          </button>
        </li>
        {shown.slice(0, batches.limit).map((c) => {
          const snippet = search.query ? search.hits.get(c.id)?.snippet : undefined;
          return (
            <li key={c.id}>
              <button type="button" class={ROW} onClick={() => onPick(c.id)}>
                <Icon name={c.temporary ? 'ghost' : 'chat'} class={cx('size-4 shrink-0', c.temporary ? 'text-accent-text' : 'text-muted')} />
                <span class="min-w-0 flex-1">
                  <span class="block truncate">{c.title}</span>
                  {snippet && <span class="block truncate text-xs text-muted">{snippet}</span>}
                </span>
                <span class="shrink-0 text-xs text-muted tabular-nums">{formatChanged(c.updatedAt)}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <MoreMark batches={batches} />
      {!shown.length && search.query && <EmptyState icon="search">{t('side.notFound')}</EmptyState>}
    </>
  );
}
