// The generate_image tool's card: the full request (before it runs and after) and the images. What a call will send is
// worked out by the media views' chunk (ToolPlan.tsx); what was sent is stored on the card
import type { ToolPart } from '../../../components/extensions';
import { Bone, Disclosure, cx } from '../../../components/ui';
import { MediaGrid } from '../../../components/media/Thumb';
import { formatUsd } from '../../../lib/i18n';
import { RequestReferences } from './Answer';
import { lazyPart } from '../lazy-views';
import type { ImageToolRequest } from '../image/tool';
import { parseImageToolDetails } from '../image/tool-details';
import { extrasText, t } from '../image/messages';

const PlannedRequest = lazyPart(
  (m) => m.PlannedRequest,
  () => (
    <div class="border-t border-line px-3 py-2">
      <Bone class="h-4 w-48" />
    </div>
  )
);

/**
 * The full request of a generate_image call: what it will send (planned, open while it waits for approval), or what was
 * sent and its cost. maxReferences: how many its model takes, when known
 */
export function RequestDetails({ req, planned, open, maxReferences }: { req: ImageToolRequest & { model: string }; planned?: boolean; open?: boolean; maxReferences?: number }) {
  const cost = req.costUsd === undefined ? t('detail.costUnknown') : req.costEstimated ? t('detail.costEstimated', { cost: formatUsd(req.costUsd) }) : t('detail.costReported', { cost: formatUsd(req.costUsd) });
  const row = (label: string, value: string | undefined, pre = false) =>
    value ? (
      <div class="grid gap-0.5 sm:grid-cols-[8rem_1fr] sm:gap-2">
        <dt class="text-muted">{label}</dt>
        <dd class={cx('min-w-0 text-ink', pre && 'whitespace-pre-wrap break-words')}>{value}</dd>
      </div>
    ) : null;
  return (
    <Disclosure class="border-t border-line px-3 py-2" defaultOpen={open} summary={`${t('detail.title')} · ${req.model} · ${cost}`}>
      <dl class="mt-2 space-y-1.5">
        {row(t('detail.model'), `${req.model}（${req.provider}）`)}
        {row(t('detail.prompt'), req.prompt, true)}
        {row(t('detail.negative'), req.negativePrompt, true)}
        {row(t('detail.size'), [req.aspectRatio, req.resolution].filter(Boolean).join(' / ') || req.size)}
        {row(t('extra.group'), extrasText(req.extra))}
        {!!req.references?.length && (
          <div class="grid gap-0.5 sm:grid-cols-[8rem_1fr] sm:gap-2">
            <dt class="text-muted">{t('detail.references')}</dt>
            <dd class="min-w-0">
              <RequestReferences refs={req.references} max={maxReferences} align="start" />
            </dd>
          </div>
        )}
        {row(t('detail.cost'), cost)}
      </dl>
      {planned && <p class="mt-2 text-faint">{t('detail.planned')}</p>}
    </Disclosure>
  );
}

/** Under a generate_image tool card: the full request (prompt, model, cost), then the images (or the "deleted" note) */
export function ImageToolDetail({ p, owner }: { p: ToolPart; owner?: { conversationId: string; messageId: string } }) {
  // Images without sizes show as squares
  const d = parseImageToolDetails(p.uiDetails);
  const ran = d.request && d.model ? { ...d.request, model: d.model } : undefined;
  return (
    <>
      {ran ? <RequestDetails req={ran} /> : p.input != null && !p.state.startsWith('output-') && <PlannedRequest p={p} />}
      {p.state === 'output-available' && d.deleted && !d.fileIds?.length && <p class="border-t border-line px-3 py-2 text-muted">{t('deleted')}</p>}
      {p.state === 'output-available' && !!d.fileIds?.length && owner && (
        <div class="border-t border-line px-3 py-2">
          <MediaGrid files={d.fileIds.map((fileId) => ({ fileId, ...d.sizes?.[fileId] }))} />
        </div>
      )}
    </>
  );
}
