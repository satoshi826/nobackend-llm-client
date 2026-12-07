// The Files tab's header: where the user is on the left (title), the search on the right. On narrow screens the search
// is an icon that opens over the title
import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { PageHeader } from '../../../components/PageHeader';
import { Icon, IconButton, SearchField } from '../../../components/ui';
import { filerQuery } from '../state';
import { t } from '../messages';

/**
 * searchIn: the folder a search looks in ('' is everything; null when listing by type or chat). children: what lies
 * over the header (the selection's actions)
 */
export function FilesHeader({ title, searchIn, children }: { title: ComponentChildren; searchIn: string | null; children?: ComponentChildren }) {
  // It stays open while it holds a query
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const hint = searchIn ? t('filer.searchIn') : t('filer.search');
  const input = (v: string) => (filerQuery.value = v);
  return (
    <PageHeader>
      {title}
      <div class="hidden w-44 shrink-0 sm:block lg:w-56">
        <SearchField class="w-full" placeholder={hint} label={t('filer.searchLabel')} value={filerQuery.value} onInput={input} />
      </div>
      <IconButton ref={opener} class="shrink-0 sm:hidden" label={t('filer.searchLabel')} onClick={() => setOpen(true)}>
        <Icon name="search" class="size-5" />
      </IconButton>
      {(open || !!filerQuery.value) && (
        <div class="panel absolute inset-0 flex items-center gap-1 rounded-2xl px-2 sm:hidden">
          <SearchField autoFocus class="min-w-0 flex-1" placeholder={hint} label={t('filer.searchLabel')} value={filerQuery.value} onInput={input} />
          <IconButton
            label={t('filer.closeSearch')}
            onClick={() => {
              filerQuery.value = '';
              setOpen(false);
              // The keyboard goes back to the search button (under the field, which goes away)
              opener.current?.focus();
            }}
          >
            <Icon name="x" class="size-5" />
          </IconButton>
        </div>
      )}
      {children}
    </PageHeader>
  );
}
