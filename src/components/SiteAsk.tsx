// What the sandbox asked for and did not get, on Ask (Settings → Running code): the sites, and whether to allow them
// this once, always (added to the list), every site from now on (no more asking), or not. Shown with a page's frame, under a code block's run,
// and on the card of a tool that ran in the sandbox
import { formatList } from '../lib/i18n';
import type { SiteAnswer } from '../lib/sandbox/client';
import { Button, Icon, cx } from './ui';
import { t } from './messages';

export function SiteAsk({ hosts, onAnswer, class: className }: { hosts: string[]; onAnswer(a: SiteAnswer): void; class?: string }) {
  return (
    <div role="group" aria-label={t('site.group')} class={cx('px-3 py-2 text-sm', className)}>
      <p class="font-medium break-words">{t('site.blocked', { hosts: formatList(hosts) })}</p>
      <div class="mt-2 flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => onAnswer('once')}>
          <Icon name="check" />
          {t('site.once')}
        </Button>
        <Button variant="outline" onClick={() => onAnswer('always')}>
          <Icon name="check" />
          {t('site.always')}
        </Button>
        <Button variant="outline" onClick={() => onAnswer('all')}>
          <Icon name="check" />
          {t('site.all')}
        </Button>
        <Button variant="outline" onClick={() => onAnswer('deny')}>
          <Icon name="x" />
          {t('site.deny')}
        </Button>
      </div>
    </div>
  );
}
