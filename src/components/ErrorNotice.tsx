// A failure as the user sees it: what happened and what to do, the provider's own words on request, and the
// actions the app can take for its kind
import type { MessageError } from '../lib/db/schema';
import type { ProviderErrorKind } from '../lib/providers/types';
import { getPreset } from '../lib/providers/registry';
import { providerById } from '../state/models';
import { contextPanelOpen, openSettings } from '../state/screen/ui';
import { IdleButton } from './IdleButton';
import { Button, Disclosure, Icon } from './ui';
import { t } from './messages';

/** Kinds where sending the same request again may work (after waiting, or after fixing the key or the balance) */
const RETRY = new Set<string>(['auth', 'insufficient-balance', 'rate-limit', 'overloaded', 'timeout', 'server', 'network-or-cors'] satisfies ProviderErrorKind[]);
/** Kinds where the same request will fail again but another model may answer it */
const OTHER_MODEL = new Set<string>(['model-unavailable', 'context-length', 'content-policy', 'bad-request'] satisfies ProviderErrorKind[]);

/**
 * What the notice offers for an error when it can run: sending the request again, and another model answering it
 * (wherever sending it again is offered too: another model, or another provider's, may answer before this one does).
 * compacted: the conversation was compacted since the request failed, so sending it again may work now
 */
export function errorOffers(error: MessageError, compacted?: boolean): { retry: boolean; otherModel: boolean } {
  // Too long, and compacted since: sending it again is the next step, not compacting
  const fitsNow = error.kind === 'context-length' && !!compacted;
  const retry = RETRY.has(error.kind) || fitsNow;
  return { retry, otherModel: retry || OTHER_MODEL.has(error.kind) };
}

/** retry / otherModel: given only where they can run (the request can be sent again; another model can answer it) */
export function ErrorNotice({ error, providerId, compacted, retry, otherModel }: { error: MessageError; providerId?: string; compacted?: boolean; retry?(): void; otherModel?(): void }) {
  const kind = error.kind;
  const cfg = providerId ? providerById(providerId) : undefined;
  const creditUrl = kind === 'insufficient-balance' && cfg ? getPreset(cfg.id).creditUrl : undefined;
  const offers = errorOffers(error, compacted);
  const actions = [
    kind === 'auth' && (
      <Button key="keys" class="text-xs" variant="outline" onClick={() => openSettings('connections')}>
        <Icon name="key" class="size-3.5" />
        {t('error.openKeys')}
      </Button>
    ),
    creditUrl && (
      <Button key="credit" class="text-xs" variant="outline" title={new URL(creditUrl).host} onClick={() => window.open(creditUrl, '_blank', 'noopener,noreferrer')}>
        <Icon name="link" class="size-3.5" />
        {t('error.addCredit')}
      </Button>
    ),
    kind === 'context-length' && !compacted && (
      <Button key="compact" class="text-xs" variant="outline" onClick={() => (contextPanelOpen.value = true)}>
        <Icon name="compress" class="size-3.5" />
        {t('error.compact')}
      </Button>
    ),
    retry && offers.retry && (
      <IdleButton key="retry" class="text-xs" variant="outline" onClick={retry}>
        <Icon name="refresh" class="size-3.5" />
        {t('msg.regenerate')}
      </IdleButton>
    ),
    otherModel && offers.otherModel && (
      <IdleButton key="other" class="text-xs" variant="outline" onClick={otherModel}>
        <Icon name="swap" class="size-3.5" />
        {t('msg.regenerateOther')}
      </IdleButton>
    )
  ].filter(Boolean);
  const said = [error.status && `HTTP ${error.status}`, error.detail].filter(Boolean).join('\n');
  return (
    <div class="mt-2 space-y-2">
      <div role="alert" class="rounded-lg border border-danger/40 bg-danger-soft px-3 py-2 text-sm text-danger">
        <div>{error.message}</div>
        {error.hint && <div class="mt-1 text-xs whitespace-pre-line opacity-80">{error.hint}</div>}
        {said && (
          <Disclosure class="mt-1 text-xs" summary={t('error.details')}>
            <pre class="mt-1 whitespace-pre-wrap break-words font-sans text-muted">{said}</pre>
          </Disclosure>
        )}
      </div>
      {actions.length > 0 && <div class="flex flex-wrap gap-1.5">{actions}</div>}
    </div>
  );
}
