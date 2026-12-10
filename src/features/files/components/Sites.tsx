// On the card of run_javascript or preview_page: the question about sites not allowed that the run or the tried page
// asked for, while it waits; then what the user answered
import type { ToolPart } from '../../../components/extensions';
import { SiteAsk } from '../../../components/SiteAsk';
import { formatList } from '../../../lib/i18n';
import { siteQuestions } from '../state';
import { parseSitesAsked } from '../tools';
import { t } from '../messages';
import { fieldsOf } from '../../../lib/parse';

export function SitesQuestion({ p, live }: { p: ToolPart; live: boolean }) {
  const q = live ? siteQuestions.value[p.toolCallId] : undefined;
  if (q) return <SiteAsk hosts={q.hosts} onAnswer={q.answer} class="border-t border-accent bg-accent-soft" />;
  const sites = parseSitesAsked(fieldsOf(p.uiDetails).sites);
  if (!sites) return null;
  return <p class="border-t border-line px-3 py-2 text-xs text-muted">{t(`sites.${sites.answer ?? 'deny'}`, { hosts: formatList(sites.hosts) })}</p>;
}
