// Tool call display (running, result, error, denied), and the approval card while awaiting approval.
// What is shown for each tool (label, icon, summary, details, approval note) comes from the tool views features register.
import { memo } from 'preact/compat';
import { useState } from 'preact/hooks';
import { isRecord } from '../../lib/parse';
import { pendingApprovals, resolveApproval } from '../../state/approvals';
import { Button, Chevron, Collapse, Disclosure, Icon, Shimmer, Spinner, TextArea, TextField, cx } from '../ui';
import { textOf, toolViewFor, type ToolPart } from '../extensions';
import { sentences, t } from '../messages';
import { formatNumber } from '../../lib/i18n';
import { t as tc } from './messages';
import { useNow } from './now';

const labelOf = (name: string) => toolViewFor(name)?.label?.(name) ?? name;

function summary(p: ToolPart): string {
  const view = toolViewFor(p.name);
  const custom = view?.summary?.(p);
  if (custom !== undefined) return custom;
  const key = view?.editableField?.key;
  const v = key && isRecord(p.input) ? p.input[key] : undefined;
  return typeof v === 'string' ? v : p.argsText;
}

/** How long a call has run, to the second: a line's time limit is told in them */
function Elapsed({ since }: { since: number }) {
  const s = Math.max(0, Math.floor((useNow() - since) / 1000));
  return <>{s < 60 ? tc('task.seconds', { n: formatNumber(s) }) : tc('task.minutesSeconds', { m: formatNumber(Math.floor(s / 60)), s: formatNumber(s % 60) })}</>;
}

function ApprovalCard({ p }: { p: ToolPart }) {
  const pending = pendingApprovals.value[p.toolCallId];
  const view = toolViewFor(p.name);
  const field = view?.editableField;
  const [value, setValue] = useState(summary(p));
  const [reason, setReason] = useState('');
  if (!pending) return null;
  const edit = field && value !== summary(p) ? { key: field.key, value } : undefined;
  const note = view?.approvalNote?.(p) ?? '';
  // Wrapped in full: what the tool is given is read whole before it runs
  const args = <pre class="rounded bg-glass p-2 text-xs break-all whitespace-pre-wrap">{p.argsText}</pre>;
  const Plan = pending.plan !== undefined ? view?.Plan : undefined;
  return (
    <div role="group" aria-label={t('tool.approvalLabel')} class="my-2 rounded-lg border border-accent bg-accent-soft p-3 text-sm">
      {/* The tool's name and the state, as on the card once it runs: a name may already say what it does ("Run JavaScript") */}
      <div class="mb-2 flex items-center gap-1.5">
        <Icon name={view?.icon ?? 'wrench'} class="size-4 shrink-0" />
        <span class="min-w-0 font-medium break-words">{labelOf(p.name)}</span>
        <span class="ml-auto shrink-0 text-xs text-muted">{t('tool.awaiting')}</span>
      </div>
      {Plan ? (
        // What it will do first; what it is given, in full, one press away
        <>
          <Plan plan={pending.plan} />
          <Disclosure class="mt-2 text-xs" summary={t('tool.arguments')}>
            <div class="pt-1.5">{args}</div>
          </Disclosure>
        </>
      ) : field ? (
        // Wrapped in full (a long address must not hide its end); one line of text, so Enter adds no line break
        <TextArea
          rows={1}
          class="block w-full resize-none font-mono break-all [field-sizing:content]"
          value={value}
          onInput={(e) => setValue(e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
          aria-label={t('tool.editableLabel', { label: textOf(field.label) })}
        />
      ) : (
        args
      )}
      <p class="mt-1.5 text-xs text-muted">
        {sentences(note, !!field && t('tool.editableNote'))}
      </p>
      {/* What the tool's own view shows before it runs (generate_image: the whole request, its reference images) */}
      {view?.Detail && (
        <div class="-mx-3 mt-2 text-xs">
          <view.Detail p={p} live />
        </div>
      )}
      <div class="mt-2 flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={() => resolveApproval(p.toolCallId, { approved: true, edit })}>
          <Icon name="check" />
          {t('tool.run')}
        </Button>
        {pending.canAlwaysAllow && (
          <Button variant="outline" onClick={() => resolveApproval(p.toolCallId, { approved: true, always: true, edit })} title={t('tool.alwaysAllowTitle', { tool: labelOf(pending.toolName) })}>
            <Icon name="check" />
            {t('tool.alwaysAllow')}
          </Button>
        )}
        <Button variant="outline" onClick={() => resolveApproval(p.toolCallId, { approved: false, reason: reason || undefined })}>
          <Icon name="x" />
          {t('tool.deny')}
        </Button>
        {/* On a line of its own where what is left beside the buttons would cut off what it is for */}
        <TextField compact
          class="min-w-0 flex-[1_1_18rem]"
          placeholder={t('tool.reasonPlaceholder')}
          value={reason}
          onInput={(e) => setReason(e.currentTarget.value)}
        />
      </div>
    </div>
  );
}

/**
 * The most of a summary its line holds: the line shows far less, and so does its tooltip (320 px wide, cut off by the
 * screen). Arguments still being written (a shell line that writes a long file) would else be laid out whole on every
 * update
 */
const SUMMARY_MAX = 10_000;

/** Drawn again only when its part (kept the same while it does not change: showMessage), live or owner change */
export const ToolCallCard = memo(function ToolCallCard({ p, live, owner }: { p: ToolPart; live: boolean; owner?: { conversationId: string; messageId: string } }) {
  const [open, setOpen] = useState(false);
  const view = toolViewFor(p.name);
  if (p.state === 'approval-requested' && live && pendingApprovals.value[p.toolCallId]) return <ApprovalCard p={p} />;
  let status: string;
  let tone = 'text-muted';
  switch (p.state) {
    case 'input-streaming':
      status = t('tool.preparing');
      break;
    case 'input-available':
      status = live ? (view?.waitingStatus?.(p) ?? t('tool.running')) : t('tool.interrupted');
      break;
    case 'approval-requested':
      status = t('tool.interruptedAwaiting');
      break;
    case 'output-available':
      status = view?.doneStatus?.(p) ?? t('tool.done');
      break;
    case 'output-denied':
      status = p.approval?.auto ? t('tool.forbidden') : t('tool.denied');
      tone = 'text-warn';
      break;
    // approval-responded: a state the app never writes
    case 'approval-responded':
    case 'output-error':
      status = t('tool.error');
      tone = 'text-danger';
  }
  const hasDetails = !!p.error || !!p.approval?.reason;
  // Not while it waits for the user: then it is their turn, not the tool's
  const running = live && (p.state === 'input-streaming' || (p.state === 'input-available' && !view?.waitingStatus?.(p)));
  const since = running ? view?.since?.(p) : undefined;
  const Detail = view?.Detail;
  const head = (
    <span class="flex items-center gap-1.5">
      {running ? <Spinner class="size-3.5 text-accent-text" /> : <Icon name={view?.icon ?? 'wrench'} class="size-3.5 shrink-0" />}
      {/* One line: the name keeps up to half of it, the status what it needs, the summary what is left (each cut
          off with an ellipsis, shown in full on hover) */}
      <span class="max-w-1/2 shrink-0 truncate font-medium">{labelOf(p.name)}</span>
      <span class="min-w-0 flex-1 basis-0 truncate text-muted">{summary(p).slice(0, SUMMARY_MAX)}</span>
      <span class={cx('min-w-0 truncate', tone)}>{running ? <Shimmer>{status}</Shimmer> : status}</span>
      {since !== undefined && (
        <span class="fade-in shrink-0 text-muted tabular-nums">
          <Elapsed since={since} />
        </span>
      )}
      {hasDetails && <Chevron open={open} />}
    </span>
  );
  return (
    <div class="my-1.5 rounded-lg border border-line text-xs break-words">
      {hasDetails ? (
        <button type="button" class="block w-full rounded-lg px-3 py-1.5 text-left hover:bg-glass-strong" onClick={() => setOpen(!open)} aria-expanded={open}>
          {head}
          {/* Why it failed, on one line under the tool's name while closed; in full below once opened */}
          {p.error && !open && <span class="mt-0.5 block truncate pl-5 text-danger">{p.error}</span>}
        </button>
      ) : (
        <div class="px-3 py-1.5">{head}</div>
      )}
      {Detail && <Detail p={p} live={live} owner={owner} />}
      <Collapse open={open} class="border-t border-line px-3 py-2">
        {p.error && <p class="text-danger">{p.error}</p>}
        {p.approval?.reason && <p class="text-muted">{t('tool.reason', { reason: p.approval.reason })}</p>}
      </Collapse>
    </div>
  );
});
