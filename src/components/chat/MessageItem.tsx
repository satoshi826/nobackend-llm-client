import { memo } from 'preact/compat';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { computed, useComputed } from '@preact/signals';
import type { MessageRecord } from '../../lib/db/schema';
import type { Part } from '../../lib/providers/types';
import { messages, messagesById, writingOf } from '../../state/screen/open';
import { continueReply } from '../../state/generation';
import { editUserMessage, regenerate, switchSibling } from '../../state/screen/actions';
import { requestHandlerFor } from '../../state/tool-registry';
import { IdleButton, IdleIconButton } from '../IdleButton';
import { isSuggesting } from '../../state/suggestions';
import { compactedSinceFailed } from '../../state/screen/context';
import { modelOf, rereadLocal } from '../../state/models';
import { settings } from '../../state/settings';
import { sentRequestsOf } from '../../state/sent-requests';
import { RequestView } from '../RequestView';
import { ErrorNotice, errorOffers } from '../ErrorNotice';
import { copyText } from '../clipboard';
import { composerFocus, heldEdit, openModelPicker } from '../../state/screen/ui';
import { setDraftText } from '../../state/drafts';
import { Markdown } from '../Markdown';
import { WentOn } from './TaskCard';
import { ToolCallCard } from './ToolCallCard';
import { SendNow, TakeBack, WhenItGoes, whenItGoes } from './WaitingMessages';
import { assistantExtras, toolViewFor, userMessageExtras } from '../extensions';
import { Button, Chevron, Collapse, Dots, Icon, IconButton, Shimmer, Spinner, TextArea, WebLink, cx, useInPlace } from '../ui';
import { t } from '../messages';
import { formatNumber, formatUsd } from '../../lib/i18n';
import { estimateCost, outputSpeed } from '../../lib/usage';
import { LOAD_TOOLS } from '../../lib/tools/deferred';

function textOf(m: MessageRecord): string {
  return m.parts.filter((p) => p.type === 'text').map((p) => p.text).join('');
}

/** Each message's place among its versions (the messages with the same parent and role), as "index count"; only for messages with versions */
const versions = computed(() => {
  const groups = new Map<string, MessageRecord[]>();
  for (const x of messages.value) {
    const k = `${x.parentId}|${x.role}`;
    const g = groups.get(k);
    if (g) g.push(x);
    else groups.set(k, [x]);
  }
  const out = new Map<string, string>();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    g.sort((a, b) => a.createdAt - b.createdAt);
    g.forEach((x, i) => out.set(x.id, `${i} ${g.length}`));
  }
  return out;
});

function SiblingNav({ m }: { m: MessageRecord }) {
  // A string, so this re-renders only when the place changes (not when another message starts or ends)
  const pos = useComputed(() => versions.value.get(m.id)).value;
  if (!pos) return null;
  const [i = 0, n = 0] = pos.split(' ').map(Number);
  return (
    <div class="flex items-center text-xs text-muted">
      <IdleIconButton label={t('msg.prevVersion')} disabled={i <= 0} onClick={() => switchSibling(m.id, -1)}>
        <Icon name="chevron-left" class="size-3.5" />
      </IdleIconButton>
      <span class="tabular-nums">
        {i + 1}/{n}
      </span>
      <IdleIconButton label={t('msg.nextVersion')} disabled={i >= n - 1} onClick={() => switchSibling(m.id, 1)}>
        <Icon name="chevron-right" class="size-3.5" />
      </IdleIconButton>
    </div>
  );
}

/** Lines of a text being written go into a block of their own every this many (growingText) */
const SETTLED_LINES = 16;

/**
 * Text (in white-space: pre-wrap) that grows as it is written, in blocks of lines that stay the same as it grows: the
 * browser lays out again only the lines after the last full block, not the whole text. It shows the same: a block
 * ending in a line end adds no empty line
 */
function growingText(text: string) {
  const blocks: string[] = [];
  let from = 0;
  let lines = 0;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) {
    if (++lines % SETTLED_LINES) continue;
    blocks.push(text.slice(from, i + 1));
    from = i + 1;
  }
  blocks.push(text.slice(from));
  return blocks.map((b, i) => (
    <span key={i} class="block">
      {b}
    </span>
  ));
}

function Reasoning({ part, streaming }: { part: Extract<Part, { type: 'reasoning' }>; streaming: boolean }) {
  const [open, setOpen] = useState(false);
  const active = streaming && part.state === 'streaming';
  const icon = <Icon name="brain" class={cx('size-3.5 shrink-0', active && 'text-accent-text motion-safe:animate-pulse')} />;
  // Thinking whose text the provider did not return (Anthropic's thinking display "omitted", say): that it thought, and nothing to open
  if (!part.text) {
    return (
      <div class="mb-3 flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs text-muted">
        {icon}
        {active ? <Shimmer>{t('msg.thinking')}</Shimmer> : <span>{t('msg.reasoningNotReturned')}</span>}
      </div>
    );
  }
  return (
    <div class="mb-3 rounded-lg border border-line">
      <button type="button" class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs text-muted hover:text-ink" onClick={() => setOpen(!open)} aria-expanded={open}>
        {icon}
        {active ? <Shimmer>{t('msg.thinking')}</Shimmer> : <span>{t('msg.reasoning')}</span>}
        <span class="text-faint">{t('msg.chars', { n: formatNumber(part.text.length) })}</span>
        <Chevron open={open} class="ml-auto" />
      </button>
      <Collapse open={open} class="border-t border-line px-3 py-2 text-[13px] break-words whitespace-pre-wrap text-muted">
        {active ? growingText(part.text) : part.text}
      </Collapse>
    </div>
  );
}

/** A tool the provider ran on its own servers (e.g. its web search): one line, nothing to approve */
function ServerToolLine({ p }: { p: Extract<Part, { type: 'server-tool' }> }) {
  const view = toolViewFor(p.name);
  const label = view?.label?.(p.name) ?? p.name;
  return (
    <div class="my-1.5 flex min-w-0 items-center gap-2 text-xs text-muted">
      {p.state === 'running' ? <Spinner class="size-3.5 shrink-0" /> : <Icon name={view?.icon ?? 'globe'} class={cx('size-3.5 shrink-0', p.state === 'error' && 'text-danger')} />}
      {/* Laid out as a tool card's line: the name keeps up to half, the state what it needs, the query what is left */}
      <span class="max-w-1/2 shrink-0 truncate font-medium text-ink">{label}</span>
      <span class="min-w-0 flex-1 basis-0 truncate">{p.query}</span>
      {p.state === 'running' ? (
        <Shimmer class="shrink-0">{t('msg.searching')}</Shimmer>
      ) : p.state === 'error' ? (
        <span class="min-w-0 truncate text-danger">{t('msg.serverToolFailed', { error: p.error ?? '' })}</span>
      ) : (
        p.resultCount != null && <span class="shrink-0 tabular-nums">{t('msg.results', { n: formatNumber(p.resultCount) })}</span>
      )}
    </div>
  );
}

function Sources({ parts }: { parts: Extract<Part, { type: 'source' }>[] }) {
  if (parts.length === 0) return null;
  return (
    <div class="mt-3">
      <div class="mb-1.5 flex items-center gap-1 text-xs text-muted">
        <Icon name="globe" class="size-3.5" />
        {t('msg.sources')}
      </div>
      <ol class="flex flex-wrap gap-2">
        {parts.map((s, i) => {
          let host = '';
          try {
            host = new URL(s.url).host;
          } catch {
            /* ignore */
          }
          return (
            <li key={s.url}>
              <WebLink href={s.url} tip={s.snippet ?? s.url} class="flex max-w-64 items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs hover:bg-glass">
                <span class="text-faint">{i + 1}</span>
                <span class="truncate">{s.title || host}</span>
                <span class="max-w-28 shrink-0 truncate text-faint">{host}</span>
              </WebLink>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** waits: it is not one of the conversation's yet (state/waiting.ts) */
function UserMessage({ m, waits }: { m: MessageRecord; waits?: boolean }) {
  // Edited in place of the message; the keyboard comes back to its Edit button
  const edit = useInPlace<HTMLButtonElement>();
  const [draft, setDraft] = useState(textOf(m));
  // An edit that could not be sent opens again with its text
  const held = useComputed(() => (heldEdit.value?.messageId === m.id ? heldEdit.value.text : undefined)).value;
  useEffect(() => {
    if (held === undefined) return;
    heldEdit.value = null;
    setDraft(held);
    edit.show();
  }, [held, edit]);
  // A request a feature answers (images, videos) can be edited only when its text means something and it can run now
  const handler = requestHandlerFor(m);
  const goes = waits ? whenItGoes(m.conversationId) : undefined;
  const editable = !handler || (handler.ready(m) && !!handler.edit?.(m, textOf(m)));
  if (edit.open) {
    return (
      <div class="ml-auto w-full max-w-[85%]">
        <TextArea
          autoFocus
          class="w-full"
          aria-label={t('msg.editLabel')}
          rows={Math.min(12, draft.split('\n').length + 1)}
          value={draft}
          onInput={(e) => setDraft(e.currentTarget.value)}
        />
        <div class="mt-2 flex justify-end gap-2">
          <Button variant="outline" onClick={() => edit.close(true)}>
            {t('msg.cancel')}
          </Button>
          <IdleButton
            variant="primary"
            disabled={!draft.trim()}
            onClick={() => {
              edit.close(true);
              void editUserMessage(m.id, draft);
            }}
          >
            <Icon name="send" />
            {t('msg.send')}
          </IdleButton>
        </div>
      </div>
    );
  }
  return (
    <div class="group flex flex-col items-end">
      {/* Not read by the model yet: a little fainter until it is */}
      <div class={cx('flex w-full flex-col items-end transition-opacity duration-300', goes && goes !== 'held' && 'opacity-80')}>
        {userMessageExtras.map((X, i) => (
          <X key={i} m={m} />
        ))}
        {textOf(m) && <UserText text={textOf(m)} held={goes === 'held'} />}
      </div>
      <div class="mt-1 flex items-center justify-end gap-2">
        {goes && <WhenItGoes goes={goes} />}
        <div class={cx('flex shrink-0 items-center gap-0.5 transition group-hover:opacity-100 focus-within:opacity-100', goes !== 'held' && 'opacity-60')}>
          {goes && <SendNow m={m} goes={goes} />}
          <SiblingNav m={m} />
          {textOf(m) && (
            <IconButton label={t('msg.copy')} onClick={() => copyText(textOf(m))}>
              <Icon name="copy" class="size-3.5" />
            </IconButton>
          )}
          {goes ? (
            <TakeBack m={m} text={textOf(m)} />
          ) : (
            editable && (
              <IdleIconButton
                ref={edit.control}
                label={t('msg.edit')}
                onClick={() => {
                  setDraft(textOf(m));
                  edit.show();
                }}
              >
                <Icon name="edit" class="size-3.5" />
              </IdleIconButton>
            )
          )}
        </div>
      </div>
    </div>
  );
}

/** Over this a user message is folded (e.g. a pasted JSON or log) */
const LONG_CHARS = 1500;
const LONG_LINES = 20;

/** The user's text: long lines wrap anywhere (no horizontal overflow); very long text is folded with a toggle */
function UserText({ text, held }: { text: string; held?: boolean }) {
  const lines = text.split('\n').length;
  const long = text.length > LONG_CHARS || lines > LONG_LINES;
  const [open, setOpen] = useState(false);
  return (
    <div class={cx('max-w-[85%] min-w-0 rounded-2xl bg-glass-strong px-4 py-2.5 font-body text-[15px] leading-7', held && 'ring-1 ring-warn/60')}>
      <div
        class={cx('whitespace-pre-wrap [overflow-wrap:anywhere]', long && !open && 'max-h-64 overflow-hidden [mask-image:linear-gradient(to_bottom,#000_65%,transparent)]')}
      >
        {text}
      </div>
      {long && (
        <button
          type="button"
          class="mt-1 flex items-center gap-1 text-xs text-muted hover:text-ink"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {t('msg.fullText', { lines: formatNumber(lines), chars: formatNumber(text.length) })}
          <Chevron open={open} />
        </button>
      )}
    </div>
  );
}

/** How often a server loading a model is asked whether it has */
const LOADING_MS = 2000;

/** While the model is waited for and nothing of its answer is there yet. loading: the connection whose server still has to load the model, which may take a minute */
function Waiting({ loading }: { loading?: string }) {
  useEffect(() => {
    if (!loading) return;
    const timer = setInterval(() => void rereadLocal(loading), LOADING_MS);
    return () => clearInterval(timer);
  }, [loading]);
  return (
    <div class="flex items-center gap-2 text-sm text-faint" role="status">
      <Dots />
      <Shimmer>{loading ? t('msg.loadingModel') : t('msg.waiting')}</Shimmer>
    </div>
  );
}

/** last: the latest message of the conversation (only it can go on) */
function AssistantMessage({ m, last }: { m: MessageRecord; last?: boolean }) {
  const streaming = m.status === 'streaming';
  const model = modelOf(m.meta?.providerId, m.meta?.model);
  const sources = m.parts.filter((p) => p.type === 'source');
  // The same array while the addresses are the same, so the text is not drawn again when nothing in it changed
  const citeKey = sources.map((s) => s.url).join('\n');
  const citations = useMemo(() => (citeKey ? citeKey.split('\n') : undefined), [citeKey]);
  const hasText = m.parts.some((p) => p.type === 'text' && p.text);
  // A tool that runs, or waits for the user (an approval, a question): what is waited for is not the model, and its card
  // says what. Loading deferred tools has no card, and is over at once
  const inTool = m.parts.some((p) => p.type === 'tool' && p.name !== LOAD_TOOLS && (p.state === 'approval-requested' || p.state === 'input-available'));
  const usage = m.meta?.usage;
  const estimated = m.meta?.costUsd == null && usage ? estimateCost(usage, model?.pricing) : undefined;
  // Told of a model on this machine only, where it is the machine's; a provider may not send all it counts
  const speed = model?.local && usage && outputSpeed(usage);
  // A feature answers this message itself (e.g. images): no waiting text, no "another model"
  const owner = assistantExtras.find((x) => x.owns?.(m));
  const owned = !!owner;
  // Its request runs again only when the feature can run it now (e.g. its provider still has a key)
  // (computed: the messages change whenever one starts or ends, the answer seldom does)
  const rerunnable = useComputed(() => {
    const request = m.parentId ? messagesById.value.get(m.parentId) : undefined;
    const handler = requestHandlerFor(request);
    return !handler || !request || handler.ready(request);
  }).value;
  const compacted = useComputed(() => compactedSinceFailed.value.has(m.id)).value;
  // The same object while the message is the same, so tool cards are not drawn again for each piece of text
  const toolOwner = useMemo(() => ({ conversationId: m.conversationId, messageId: m.id }), [m.conversationId, m.id]);
  // A failed answer's ways to regenerate are in its error notice when it shows any: the footer then has none (its ↻
  // or ▾ alone, next to the notice's buttons, would read as something else)
  const ended = m.meta?.finishReason;
  // One cut off in the background says so in place of the error the broken request gave
  const failed = m.status === 'error' && ended !== 'background' ? m.error : undefined;
  const offers = failed ? errorOffers(failed, compacted) : undefined;
  // So are a task's in its card, but for one that ended well
  const inFooter = rerunnable && (!m.task || m.task.ended?.how === 'done') && !(offers && (offers.retry || (!owned && offers.otherModel)));
  // The developer button: shows the requests recorded for this reply in this session
  const [reqOpen, setReqOpen] = useState(false);
  // The tray of the line under the answer that is open (AssistantExtra.Tray), by its extra's id
  const [tray, setTray] = useState<string | null>(null);
  const showReq = settings.value.developerMode && sentRequestsOf(m.id).length > 0;
  return (
    <div class="group">
      {m.parts.map((p, i) => {
        if (p.type === 'reasoning') return <Reasoning key={i} part={p} streaming={streaming} />;
        if (p.type === 'text') return <Markdown key={i} text={p.text} streaming={streaming && p.state === 'streaming'} citations={citations} place={{ conv: m.conversationId }} answer={m.id} />;
        // Loading deferred tools is the model's own bookkeeping: the user sees the tools it then calls
        if (p.type === 'tool') return p.name === LOAD_TOOLS ? null : <ToolCallCard key={i} p={p} live={streaming} owner={toolOwner} />;
        if (p.type === 'server-tool') return <ServerToolLine key={i} p={p} />;
        return null;
      })}
      {assistantExtras.map((X) => X.Component && <X.Component key={X.id} m={m} />)}
      {streaming && !owned && !hasText && !m.parts.some((p) => p.type === 'reasoning') &&
        (inTool ? (
          // Its line stays, empty: a quick tool would have all that is shown move up and down again
          <div class="text-sm" aria-hidden="true">&nbsp;</div>
        ) : (
          <Waiting loading={model?.local?.loaded === false ? model.providerId : undefined} />
        ))}
      {failed && (
        <ErrorNotice
          error={failed}
          providerId={m.meta?.providerId}
          compacted={compacted}
          retry={rerunnable ? () => regenerate(m.id) : undefined}
          otherModel={rerunnable && !owned ? () => openModelPicker({ kind: 'regenerate', assistantId: m.id }) : undefined}
        />
      )}
      {m.status === 'aborted' && <div class="mt-1 text-xs text-muted">{t(ended === 'closed' ? 'msg.closed' : 'msg.stopped')}</div>}
      {!!m.meta?.truncated && (
        <div class="mt-1 text-xs text-warn">
          {t('msg.truncated', { n: formatNumber(m.meta.truncated) })}
        </div>
      )}
      {ended === 'length' && <div class="mt-1 text-xs text-warn">{t('msg.lengthLimit')}</div>}
      {ended === 'content-filter' && <div class="mt-1 text-xs text-warn">{t('msg.contentFilter')}</div>}
      {/* One closed for the user's next message says so only while none follows it (they took it back) */}
      {(ended === 'limit' || ended === 'background' || (ended === 'followed' && last)) && (
        <div class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span class="text-xs text-warn">{ended === 'limit' ? t('msg.stepLimit', { n: formatNumber(m.parts.filter((p) => p.type === 'step-start').length + 1) }) : t(ended === 'followed' ? 'msg.followed' : 'msg.background')}</span>
          {last && (
            <IdleButton class="text-xs" variant="outline" onClick={() => void continueReply(m)}>
              <Icon name="play" class="size-3.5" />
              {t('msg.continue')}
            </IdleButton>
          )}
        </div>
      )}
      <Sources parts={sources} />
      {!streaming && (
        <div class="mt-1.5 flex flex-wrap items-center gap-0.5 text-xs text-muted opacity-70 transition group-hover:opacity-100 focus-within:opacity-100">
          <SiblingNav m={m} />
          {textOf(m) && (
            <IconButton label={t('msg.copy')} onClick={() => copyText(textOf(m))}>
              <Icon name="copy" class="size-3.5" />
            </IconButton>
          )}
          {/* One regenerate control: the arrow reruns with the same model, the chevron picks another model */}
          {inFooter && (
            <span class="inline-flex items-center rounded-[10px] transition hover:bg-glass">
              <IdleIconButton label={t('msg.regenerate')} onClick={() => regenerate(m.id)} class="group/re">
                <Icon name="refresh" class="size-3.5 transition-transform duration-500 group-hover/re:rotate-180" />
              </IdleIconButton>
              {!owned && (
                <IdleIconButton
                  label={t('msg.regenerateOther')}
                  class="-ml-1 px-1.5!"
                  onClick={() => openModelPicker({ kind: 'regenerate', assistantId: m.id })}
                >
                  <Icon name="chevron-down" class="size-3" />
                </IdleIconButton>
              )}
            </span>
          )}
          {showReq && (
            <IconButton label={t('msg.request')} aria-pressed={reqOpen} class={cx(reqOpen && 'bg-glass-strong')} onClick={() => setReqOpen(!reqOpen)}>
              <Icon name="code" class="size-3.5" />
            </IconButton>
          )}
          {assistantExtras.map((X) => X.Tray && <X.Tray.Button key={X.id} m={m} open={tray === X.id} onToggle={() => setTray(tray === X.id ? null : X.id)} />)}
          {owner?.Footer ? (
            <owner.Footer m={m} />
          ) : (
            <>
              <span class="ml-1 truncate" data-tip={m.meta?.model}>
                {model?.name ?? m.meta?.model}
              </span>
              {usage && (
                <span class="ml-2 tabular-nums" data-tip={t('msg.tokensTitle')}>
                  {t('msg.tokens', { input: usage.inputTokens != null ? formatNumber(usage.inputTokens) : '?', output: usage.outputTokens != null ? formatNumber(usage.outputTokens) : '?' })}
                </span>
              )}
              {speed && (
                <span class="ml-2 tabular-nums" data-tip={t('msg.speedTitle')}>
                  {t('msg.speed', { n: formatNumber(speed, { maximumSignificantDigits: speed < 100 ? 2 : 3 }) })}
                </span>
              )}
              {!!usage?.cachedInputTokens && (
                <span class="ml-1 text-ok tabular-nums" data-tip={t('msg.cachedTitle')}>
                  {t('msg.cached', { n: formatNumber(usage.cachedInputTokens) })}
                </span>
              )}
              {!!usage?.webSearches && (
                <span class="ml-2 tabular-nums" data-tip={t('msg.webSearchesTitle')}>
                  {t('msg.webSearches', { n: formatNumber(usage.webSearches) })}
                </span>
              )}
              {m.meta?.costUsd != null ? (
                <span class="ml-2 tabular-nums" data-tip={t('msg.costTitle')}>
                  {formatUsd(m.meta.costUsd)}
                </span>
              ) : (
                estimated != null && (
                  // No cost reported (e.g. OpenAI, Anthropic): estimated from the model's list price, and marked so
                  <span class="ml-2 tabular-nums" data-tip={t('msg.costEstimatedTitle')}>
                    ≈{formatUsd(estimated)}
                  </span>
                )
              )}
            </>
          )}
        </div>
      )}
      {!streaming &&
        assistantExtras.map(
          (X) =>
            X.Tray && (
              <Collapse key={X.id} open={tray === X.id}>
                {tray === X.id && <X.Tray.Content m={m} />}
              </Collapse>
            )
        )}
      {showReq && reqOpen && <RequestView replyId={m.id} />}
    </div>
  );
}

function CompactionDivider({ m, c }: { m: MessageRecord; c: NonNullable<MessageRecord['compaction']> }) {
  const [open, setOpen] = useState(false);
  return (
    <div class="my-2">
      <div class="flex items-center gap-2 text-xs text-muted">
        <span class="h-px flex-1 bg-glass-strong" />
        <button type="button" class="flex items-center gap-1 rounded-md px-2 py-1 hover:bg-glass-strong" onClick={() => setOpen(!open)} aria-expanded={open}>
          <Icon name="compress" class="size-3.5" />
          {t(c.auto ? 'msg.compactedAuto' : 'msg.compacted', { n: formatNumber(c.count) })}
          <Chevron open={open} />
        </button>
        <span class="h-px flex-1 bg-glass-strong" />
      </div>
      <p class="mt-1 text-center text-[11px] text-faint">{t('msg.compactedNote')}</p>
      <Collapse open={open} class="pt-2">
        <div class="rounded-xl border border-line bg-glass p-3">
          <Markdown text={c.summary} place={{ conv: m.conversationId }} />
          {c.model && <div class="mt-2 text-xs text-muted">{t('msg.compactModel', { name: modelOf(m.meta?.providerId, c.model)?.name ?? c.model })}</div>}
        </div>
      </Collapse>
    </div>
  );
}

/** Reply suggestions shown below the latest answer. Clicking one puts it in the input box (it can be edited before sending) */
function Suggestions({ m }: { m: MessageRecord }) {
  const loading = isSuggesting(m);
  const suggestions = m.suggestions ?? [];
  if (!settings.value.replySuggestions || (!loading && !suggestions.length)) return null;
  return (
    <div class="mt-3 flex flex-wrap gap-1.5" role="group" aria-label={t('msg.suggestions')}>
      {loading && !suggestions.length ? (
        <span class="flex items-center gap-1.5 text-xs text-faint" role="status">
          <Spinner class="size-3" />
          <Shimmer>{t('msg.suggesting')}</Shimmer>
        </span>
      ) : (
        suggestions.map((s) => (
          <button
            key={s}
            type="button"
            class="max-w-full truncate rounded-full border border-line px-3 py-1 text-left text-[13px] text-ink hover:border-line-strong hover:bg-glass"
            data-tip={s}
            onClick={() => {
              setDraftText(m.conversationId, s);
              composerFocus.value++;
            }}
          >
            {s}
          </button>
        ))
      )}
    </div>
  );
}

/** One message. Memoized: while a reply streams, only that reply's object changes, so the others are skipped */
export const MessageItem = memo(function MessageItem({ m: stored, isLast, waits }: { m: MessageRecord; isLast?: boolean; waits?: boolean }) {
  // Once, as it comes: a message that waited is taken in where it is
  const [comes] = useState(() => Date.now() - stored.createdAt < 4000);
  // While it is written, its latest copy (only this message draws again as it grows)
  const m = writingOf(stored.id)?.value ?? stored;
  if (m.compaction) return <CompactionDivider m={m} c={m.compaction} />;
  return (
    <div class={cx('py-3', comes && 'rise')} data-message-id={m.id} data-reflow>
      {m.wake ? <WentOn m={m} /> : m.role === 'user' ? <UserMessage m={m} waits={waits} /> : <AssistantMessage m={m} last={isLast} />}
      {isLast && m.role === 'assistant' && m.status !== 'streaming' && <Suggestions m={m} />}
    </div>
  );
});
