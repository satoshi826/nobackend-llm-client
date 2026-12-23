// Chat header: conversation title, what features show beside it (the working folder), temporary chat, context meter
// (with the conversation's cost), tools and output (the model is chosen in the input box: see Composer)
import { currentConv, isDraft, messagesLoaded, startNewChat, isStreaming } from '../../state/screen/open';
import { swap } from '../../state/screen/motion';
import { compactConversation, compacting } from '../../state/compaction';
import { compactionPreview, contextUsage, lastCompaction } from '../../state/screen/context';
import { settings } from '../../state/settings';
import { contextPanelOpen, openSettings } from '../../state/screen/ui';
import { conversationCosts, loadConversationCost } from '../../state/request-helpers';
import { Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Badge, Button, Chip, Icon, Spinner, cx } from '../ui';
import { Popover } from '../menu';
import { PageHeader } from '../PageHeader';
import { chatHeaderParts } from '../extensions';
import { sentences } from '../messages';
import { t } from './messages';
import { ChatOptionsButton } from './ChatOptions';
import { formatNumber, formatUsd } from '../../lib/i18n';

/** Where the context goes, in the order shown; the shades tell the parts of the bar apart (no colors of their own) */
const PARTS = [
  ['instructions', 'bg-accent'],
  ['notes', 'bg-accent/75'],
  ['summary', 'bg-accent/55'],
  ['messages', 'bg-accent/40'],
  ['attachments', 'bg-accent/28'],
  ['tools', 'bg-accent/18']
] as const;

/** The context meter: its percentage in the header; pressing it opens where the context goes and the compaction */
function ContextMeter() {
  const open = contextPanelOpen.value;
  const setOpen = (v: boolean) => (contextPanelOpen.value = v);
  const ref = useRef<HTMLButtonElement>(null);
  // Counted once every message of the conversation is read (a long one's latest messages show before the rest is read),
  // after what was read is drawn (an effect runs after the paint): on a long one the count takes about as long as the
  // read, and in the same task the two would hold off input twice as long
  const loaded = messagesLoaded.value;
  const [counted, setCounted] = useState(loaded);
  useEffect(() => setCounted(loaded), [loaded]);
  const u = loaded && counted ? contextUsage.value : null;
  const pct = u?.ratio != null ? Math.round(u.ratio * 100) : null;
  const busy = compacting.value.has(currentConv.value.id);
  // What the button shows; its name says the same, so it is found by what is seen
  const shown = !u ? '' : pct != null ? `${formatNumber(pct)}%` : `${formatNumber(Math.round(u.total / 1000))}K`;
  const tone = pct == null ? '' : pct >= 80 ? 'text-danger' : pct >= 60 ? 'text-warn' : '';
  return (
    <>
      <Button
        ref={ref}
        aria-label={shown ? t('context.labelShown', { shown }) : t('context.label')}
        title={t('context.label')}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-busy={busy}
        onClick={() => setOpen(!open)}
        class={cx('text-xs', tone, open && 'bg-glass-strong')}
      >
        {busy ? <Spinner class="size-4" /> : <Icon name="compress" class="size-4" />}
        {shown && <span class="tabular-nums">{shown}</span>}
      </Button>
      {open && (
        <Popover anchor={ref.current} onClose={() => setOpen(false)} placement="bottom-end" role="dialog" label={t('context.label')} class="w-80 p-4!">
          <ContextDetails pct={pct} tone={tone} busy={busy} onSettings={() => setOpen(false)} />
        </Popover>
      )}
    </>
  );
}

/** Estimated total cost of this conversation (replies, summaries, reply suggestions, images), with a way to Usage */
function ConversationCost({ onOpen }: { onOpen(): void }) {
  const conv = currentConv.value;
  useEffect(() => {
    if (!conv.temporary) void loadConversationCost(conv.id);
  }, [conv.id, conv.temporary]);
  const c = conversationCosts.value[conv.id];
  if (!c || (c.usd === 0 && c.unknown === 0)) return null;
  return (
    <div class="space-y-1 border-t border-line pt-4 text-xs">
      <div class="flex items-center gap-2">
        <span class="min-w-0 flex-1 text-ink">{t('context.cost')}</span>
        <span class="tabular-nums text-ink-strong">
          ≈ {formatUsd(c.usd)}
          {c.unknown > 0 && '+'}
        </span>
        <Button
          class="shrink-0 text-xs"
          onClick={() => {
            onOpen();
            openSettings('usage');
          }}
        >
          <Icon name="chart" class="size-3.5" />
          {t('context.usage')}
        </Button>
      </div>
      <p class="text-muted">{sentences(t('context.costNote'), c.unknown > 0 && t('context.costUnknown', { n: formatNumber(c.unknown) }), c.estimated && t('context.costEstimated'))}</p>
    </div>
  );
}

function ContextDetails({ pct, tone, busy, onSettings }: { pct: number | null; tone: string; busy: boolean; onSettings(): void }) {
  const u = contextUsage.value;
  const plan = compactionPreview.value;
  const last = lastCompaction.value;
  const s = settings.value;
  const scale = u.limit ?? u.total;
  const label = (k: (typeof PARTS)[number][0]) => (k === 'messages' ? t('context.messages', { n: formatNumber(u.count) }) : t(`context.${k}`));
  return (
    <div class="space-y-4">
      <div class="space-y-2">
        <div class="flex items-baseline justify-between gap-3">
          <h2 class="font-medium text-ink-strong">{t('context.label')}</h2>
          {pct != null && <span class={cx('text-sm tabular-nums', tone || 'text-muted')}>{pct}%</span>}
        </div>
        <div class="flex h-2 overflow-hidden rounded-full bg-sunken" aria-hidden="true">
          {scale > 0 && PARTS.map(([k, shade]) => u[k] > 0 && <span key={k} class={shade} style={{ width: `${Math.min(100, (u[k] / scale) * 100)}%` }} />)}
        </div>
        <p class="text-xs text-muted tabular-nums">
          {u.limit ? t('context.used', { tokens: formatNumber(u.total), limit: formatNumber(u.limit) }) : t('context.usedNoLimit', { tokens: formatNumber(u.total) })}
        </p>
      </div>

      <ul class="space-y-1 text-xs">
        {PARTS.map(
          ([k, shade]) =>
            u[k] > 0 && (
              <Fragment key={k}>
                <li class="flex items-center gap-2">
                  <span class={cx('size-2 shrink-0 rounded-sm', shade)} aria-hidden="true" />
                  <span class="min-w-0 flex-1 text-ink">{label(k)}</span>
                  <span class="tabular-nums text-muted">{formatNumber(u[k])}</span>
                </li>
                {/* The working folder's AGENTS.md, sent with the instructions */}
                {k === 'instructions' && u.agentsMd > 0 && (
                  <li class="flex items-center gap-2 pl-4 text-muted">
                    <span class="min-w-0 flex-1">{t('context.agentsMd')}</span>
                    <span class="tabular-nums">{formatNumber(u.agentsMd)}</span>
                  </li>
                )}
              </Fragment>
            )
        )}
      </ul>

      <p class="text-xs text-muted">
        {sentences(t('context.estimate'), !u.limit && t('context.noLimit'), u.budget != null && u.total > u.budget && t('context.overBudget'))}
      </p>

      <ConversationCost onOpen={onSettings} />

      <div class="space-y-3 border-t border-line pt-4">
        <div class="flex items-center gap-2 text-xs text-muted">
          <span class="min-w-0 flex-1">{s.autoCompact ? t('context.autoOn', { n: formatNumber(Math.round(s.compactThreshold * 100)) }) : t('context.autoOff')}</span>
          <Button
            class="shrink-0 text-xs"
            onClick={() => {
              onSettings();
              openSettings('chat');
            }}
          >
            <Icon name="settings" class="size-3.5" />
            {t('context.settings')}
          </Button>
        </div>
        {last && (
          <p class="flex gap-1.5 text-xs text-muted">
            <Icon name="check" class="mt-0.5 size-3.5 shrink-0" />
            {t('context.compacted', { n: formatNumber(last.count) })}
          </p>
        )}
        <p class="text-xs text-ink">
          {plan
            ? sentences(
                t('context.plan', { kept: formatNumber(plan.kept), n: formatNumber(plan.count), model: plan.model }),
                plan.inputUsd != null ? t('context.planSendCost', { tokens: formatNumber(plan.tokens), cost: formatUsd(plan.inputUsd) }) : t('context.planSend', { tokens: formatNumber(plan.tokens) })
              )
            : t('context.tooShort')}
        </p>
        <Button variant="primary" class="w-full" disabled={!plan?.ready || busy || isStreaming.value} aria-busy={busy} onClick={() => void compactConversation(currentConv.value)}>
          {busy ? <Spinner class="size-4" /> : <Icon name="compress" />}
          {t('context.compact')}
        </Button>
      </div>
    </div>
  );
}


export function Header() {
  const conv = currentConv.value;
  const draft = isDraft.value;
  const parts = chatHeaderParts.filter((p) => p.shown(conv));
  return (
    <PageHeader>
      {/* On a phone a part that names something about the conversation (its working folder) takes the title's place;
          the title stays the page's heading for screen readers */}
      <div class="group/title flex min-w-0 items-center gap-1">
        {parts.map((p) => (
          <p.Component key={p.id} conv={conv} />
        ))}
        <h1 class="min-w-0 truncate px-1.5 text-sm font-medium text-ink-strong max-md:group-has-[[data-names]]/title:sr-only">{draft ? t('header.newChat') : conv.title}</h1>
      </div>
      <div class="ml-auto flex shrink-0 items-center gap-0.5">
        {draft ? (
          // Before the first message, the new chat can be switched to/from a temporary (unsaved) chat here
          <Chip
            aria-pressed={!!conv.temporary}
            on={!!conv.temporary}
            title={conv.temporary ? t('header.tempOnTitle') : t('header.tempOffTitle')}
            class="h-7! px-2.5!"
            // The other kind of new chat in its place (§3.5 swap)
            onClick={() => swap(null, 'chat', () => startNewChat(!conv.temporary))}
          >
            <Icon name="ghost" class="size-3.5" />
            {/* Its name on a phone too, where only the icon shows */}
            <span class="sr-only whitespace-nowrap sm:not-sr-only">{conv.temporary ? t('header.tempOn') : t('header.temp')}</span>
          </Chip>
        ) : (
          conv.temporary && (
            <Badge title={t('header.tempBadgeTitle')}>
              <Icon name="ghost" class="size-3" />
              <span class="sr-only whitespace-nowrap sm:not-sr-only">{t('header.temp')}</span>
            </Badge>
          )
        )}
        {!draft && <ContextMeter />}
        <ChatOptionsButton />
      </div>
    </PageHeader>
  );
}
