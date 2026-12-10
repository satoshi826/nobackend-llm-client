// Web search results in tool cards
import type { ToolPart } from '../../../components/extensions';
import { Disclosure, WebLink } from '../../../components/ui';
import { isRecord } from '../../../lib/parse';
import { t } from '../messages';

/** The results a web_search card keeps (none when its details hold none) */
export function searchResultsOf(details: unknown): { title: string; url: string }[] {
  const results = isRecord(details) && Array.isArray(details.results) ? details.results : [];
  return results.flatMap((r: unknown) => (isRecord(r) && typeof r.url === 'string' ? [{ url: r.url, title: typeof r.title === 'string' ? r.title : r.url }] : []));
}

/** Search results under a web_search card (collapsed) */
export function SearchResults({ p }: { p: ToolPart }) {
  const results = searchResultsOf(p.uiDetails);
  if (p.state !== 'output-available' || !results.length) return null;
  return (
    <Disclosure class="border-t border-line px-3 py-2" summary={t('card.showResults')}>
      <ol class="mt-1 list-decimal space-y-0.5 pl-5">
        {results.map((r) => (
          <li key={r.url}>
            <WebLink href={r.url} class="text-accent-text underline">
              {r.title}
            </WebLink>
          </li>
        ))}
      </ol>
    </Disclosure>
  );
}
