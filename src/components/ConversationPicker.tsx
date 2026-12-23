// Choosing a conversation to send something to (files from the Files tab, to attach), or one of a folder's to open
// (the Files tab): a new chat first, then the
// conversations, the most recently changed first, searched as the sidebar searches them. A temporary chat is listed
// only while it is the open one: the others are left behind. The list is drawn in batches as it scrolls (it may hold
// thousands)
import { useContext, useMemo } from 'preact/hooks';
import type { Conversation } from '../lib/db/schema';
import { conversations } from '../state/conversations';
import { currentId } from '../state/screen/open';
import { formatChanged } from '../lib/i18n';
import { matches, useConversationSearch } from './conversation-search';
import { Chooser, ChooserList, ChooserRow } from './Chooser';
import { EmptyState, MoreMark, ScrollArea, useBatches } from './ui';
import { t } from './messages';

const BATCH = 100;

/**
 * A dialog over the screen; pressing a row picks it (null: a new chat) and closes the dialog. among: the conversations
 * to choose from, when not all of them (those of a folder)
 */
export function ConversationPicker({ title, among, onPick, onClose }: { title: string; among?: Conversation[]; onPick(id: string | null): void; onClose(): void }) {
  return (
    <Chooser
      title={title}
      search={{ label: t('side.searchLabel'), placeholder: t('side.searchPlaceholder') }}
      onClose={onClose}
      rows={(q) => (
        <PickerList
          query={q}
          among={among}
          onPick={(id) => {
            onClose();
            onPick(id);
          }}
        />
      )}
    />
  );
}

function PickerList({ query, among, onPick }: { query: string; among?: Conversation[]; onPick(id: string | null): void }) {
  const search = useConversationSearch(query);
  const all = among ?? conversations.value;
  const open = currentId.value;
  const shown = useMemo(() => all.filter((c) => (!c.temporary || c.id === open) && matches(search, c)).sort((a, b) => b.updatedAt - a.updatedAt), [all, open, search]);
  const area = useContext(ScrollArea);
  const batches = useBatches(shown.length, BATCH, area, [search.query]);
  return (
    <>
      <ChooserList>
        {/* Not filtered by the search, as in the sidebar */}
        <ChooserRow icon="plus" label={t('side.newChat')} onPick={() => onPick(null)} />
        {shown.slice(0, batches.limit).map((c) => (
          <ChooserRow
            key={c.id}
            icon={c.temporary ? 'ghost' : 'chat'}
            iconClass={c.temporary ? 'text-accent-text' : undefined}
            label={c.title}
            sub={search.query ? search.hits.get(c.id)?.snippet : undefined}
            end={formatChanged(c.updatedAt)}
            onPick={() => onPick(c.id)}
          />
        ))}
      </ChooserList>
      <MoreMark batches={batches} />
      {!shown.length && search.query && <EmptyState icon="search">{t('side.notFound')}</EmptyState>}
    </>
  );
}
