// Settings → Privacy and data: the log of fetches through the fetch page (lib/fetch-log.ts), for the user to see what
// left the browser, above all what went without a question. The group says how many are kept and when the last was;
// the log itself, newest first, opens in a dialog over Settings
import { useEffect, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { clearFetchLog, listFetchLog } from '../../state/fetch-page';
import { conversationTitles } from '../../state/conversations';
import { openConversation } from '../../state/screen/open';
import { modal } from '../../state/screen/ui';
import { showToast } from '../../state/toast';
import type { FetchLogEntry } from '../../lib/fetch-log';
import { readable } from '../../lib/fetcher/readable';
import { formatBytes, formatDateTime, formatNumber } from '../../lib/i18n';
import { askConfirm } from '../ConfirmDialog';
import { Button, Icon, Modal } from '../ui';
import { Group, Row } from './settings-ui';
import { t } from './messages';

/** Entries drawn at first, and added by each press of "show more" */
const PAGE = 50;

/** What came of a fetch, in words */
function outcomeText(o: FetchLogEntry['outcome']): string {
  switch (o.kind) {
    case 'fetched':
      return t(o.asked ? 'fetchLog.fetchedAsked' : 'fetchLog.fetchedAuto', { size: formatBytes(o.bytes) });
    case 'failed':
      return t(o.asked ? 'fetchLog.failedAsked' : 'fetchLog.failedAuto');
    case 'declined':
      return t('fetchLog.declined');
    case 'stopped':
      return t('fetchLog.stopped');
  }
}

function Entry({ e }: { e: FetchLogEntry }) {
  const o = e.outcome;
  const chat = e.conversationId;
  const title = chat ? conversationTitles.value.get(chat) : undefined;
  return (
    <li class="px-4 py-3 text-xs">
      <p class="flex flex-wrap gap-x-2 text-muted">
        <span>{formatDateTime(e.at)}</span>
        <span>{t(`fetchLog.${e.kind}`)}</span>
        <span class="text-ink">{outcomeText(o)}</span>
      </p>
      <p class="mt-1 font-mono text-ink [overflow-wrap:anywhere]">{readable(e.url)}</p>
      {o.kind === 'fetched' && o.finalUrl !== e.url && <p class="mt-0.5 font-mono text-muted [overflow-wrap:anywhere]">{t('fetchLog.redirected', { url: readable(o.finalUrl) })}</p>}
      {o.kind === 'failed' && <p class="mt-0.5 text-muted">{o.reason}</p>}
      {chat && title !== undefined && (
        <button
          type="button"
          class="-mx-1.5 mt-1 flex max-w-full min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-muted hover:bg-glass-strong hover:text-ink"
          data-tip={t('fetchLog.open', { title })}
          aria-label={t('fetchLog.open', { title })}
          onClick={() => {
            modal.value = null;
            void openConversation(chat);
          }}
        >
          <Icon name="chat" class="size-3.5 shrink-0" />
          <span class="truncate">{title}</span>
        </button>
      )}
    </li>
  );
}

/** The log, newest first, a page at a time, and clearing it */
function FetchLogDialog({ log, onCleared, onClose }: { log: FetchLogEntry[]; onCleared(): void; onClose(): void }) {
  const [shown, setShown] = useState(PAGE);
  // At the page root: the settings dialog's glass (backdrop-filter) would otherwise hold a fixed layer inside it
  return createPortal(
    <Modal title={t('fetchLog.title')} onClose={onClose} fullOnPhone>
      {log.length ? (
        <div class="flex flex-col items-start gap-4">
          <ul class="divide-y divide-line self-stretch rounded-2xl border border-line bg-glass">
            {log.slice(0, shown).map((e) => (
              <Entry key={e.id} e={e} />
            ))}
          </ul>
          {log.length > shown && (
            <Button class="text-xs" onClick={() => setShown(shown + PAGE)}>
              {t('fetchLog.more', { n: formatNumber(Math.min(PAGE, log.length - shown)) })}
            </Button>
          )}
          <Button
            variant="danger"
            onClick={() =>
              void askConfirm({ title: t('fetchLog.clearTitle'), message: t('fetchLog.clearMessage'), confirmLabel: t('fetchLog.clearConfirm'), danger: true }).then(async (ok) => {
                if (!ok) return;
                await clearFetchLog();
                onCleared();
                showToast(t('fetchLog.cleared'));
              })
            }
          >
            <Icon name="trash" />
            {t('fetchLog.clear')}
          </Button>
        </div>
      ) : (
        <p class="text-sm text-muted">{t('fetchLog.empty')}</p>
      )}
    </Modal>,
    document.body
  );
}

export function FetchLogGroup() {
  const [log, setLog] = useState<FetchLogEntry[] | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    void listFetchLog().then(setLog);
  }, []);
  const latest = log?.[0];
  return (
    <Group title={t('fetchLog.title')} help={t('fetchLog.help')}>
      <Row
        label={log ? (latest ? t('fetchLog.summary', { n: formatNumber(log.length), time: formatDateTime(latest.at) }) : t('fetchLog.empty')) : undefined}
        control={
          <Button variant="outline" class="text-xs" disabled={!log} onClick={() => setOpen(true)}>
            <Icon name="eye" class="size-3.5" />
            {t('fetchLog.show')}
          </Button>
        }
      />
      {open && log && <FetchLogDialog log={log} onCleared={() => setLog([])} onClose={() => setOpen(false)} />}
    </Group>
  );
}
