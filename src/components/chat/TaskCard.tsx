// A task (state/tasks.ts) as the conversation shows it: its card, and the line above the input box with the list it
// opens. What a kind of task is called comes from its view (components/extensions.ts); the card's content is its feature's.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { MessageRecord, TaskRecord } from '../../lib/db/schema';
import { isNotice } from '../../lib/chat/request';
import { formatNumber, formatUsd } from '../../lib/i18n';
import { pendingApprovals } from '../../state/approvals';
import { currentConv } from '../../state/screen/open';
import { seeMessage } from '../../state/screen/actions';
import { goOnLater, letGoOn, MOST_BY_ITSELF } from '../../state/go-on';
import { askedToGoOn } from '../../state/screen/context';
import { fileShown, openPane } from '../../state/screen/pane';
import { settings } from '../../state/settings';
import { activeTasks, stopTask, taskProgress, tasksLoaded } from '../../state/tasks';
import { taskViewFor, toolViewFor } from '../extensions';
import { Popover } from '../menu';
import { Button, Chevron, Collapse, Icon, cx } from '../ui';
import { Mark } from '../LiveMark';
import { sentences } from '../messages';
import { t } from './messages';

/** How long, in the unit that says enough: a task runs for minutes */
const spanText = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? t('task.seconds', { n: formatNumber(s) }) : t('task.minutes', { n: formatNumber(Math.floor(s / 60)) });
};

/** How far a running task is: what is known of its share and its time (drawn again each second) */
function Running({ id, startedAt }: { id: string; startedAt: number | undefined }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const share = taskProgress.value.get(id);
  if (startedAt === undefined) return <>{t('task.waiting')}</>;
  const time = spanText(now - startedAt);
  return <>{share === undefined ? t('task.elapsed', { time }) : t('task.progress', { p: formatNumber(Math.round(share * 100)), time })}</>;
}

/** A card's task: a message that is one, or the row of one a tool call or the user, from a file, started */
const taskOf = (card: MessageRecord | TaskRecord) => ('role' in card ? card.task : { id: card.id, kind: card.kind, ended: (card.call ?? card.from)?.ended });

/** How a card's task is now: running (its row), or how it ended. One whose row is gone (a conversation brought back from its copy) is lost */
export function taskState(card: MessageRecord | TaskRecord) {
  const x = taskOf(card);
  const running = activeTasks.value.find((t) => t.id === x?.id);
  return { running, how: x?.ended?.how ?? (running || !tasksLoaded.value ? undefined : ('lost' as const)) };
}

/**
 * The card of a task; a row is a part of what it was started from, its tool call's card or its file. children: what its
 * kind shows under its first line
 */
export function TaskCard({ card, children }: { card: MessageRecord | TaskRecord; children?: ComponentChildren }) {
  const x = taskOf(card);
  const view = taskViewFor(x?.kind ?? '');
  const { running, how } = taskState(card);
  const ended = x?.ended;
  const time = ended?.startedAt === undefined ? '' : spanText(ended.at - ended.startedAt);
  const share = running && taskProgress.value.get(running.id);
  if (!view) return null;
  return (
    <div class={cx('text-xs', 'role' in card ? 'my-2 rounded-lg border border-line' : 'border-t border-line')}>
      <div class="flex items-center gap-1.5 px-3 py-2">
        <Icon name={view.icon} class="size-4 shrink-0" />
        <span class="shrink-0 font-medium">{view.label()}</span>
        <span class="min-w-0 flex-1 truncate text-muted">{view.summary(card)}</span>
        <span class={cx('shrink-0 whitespace-nowrap tabular-nums', how === 'failed' ? 'text-danger' : how === 'lost' ? 'text-warn' : 'text-muted')}>
          {how ? [t(`task.${how}`), how !== 'lost' && time].filter(Boolean).join(t('task.between')) : <Running id={x?.id ?? ''} startedAt={running?.startedAt} />}
        </span>
      </div>
      {share !== undefined && (
        <div class="mx-3 mb-2 h-1 overflow-hidden rounded-full bg-sunken" role="progressbar" aria-label={t('task.share')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
          <span class="block h-full origin-left rounded-full bg-accent transition-transform duration-300" style={{ transform: `scaleX(${share})` }} />
        </div>
      )}
      <div class="space-y-2 px-3 pb-2.5 text-muted empty:hidden">
        {children}
        {running && (
          <Button variant="outline" class="text-xs pointer-coarse:h-10" onClick={() => void stopTask(running.id)}>
            <Icon name="stop" class="size-3.5" />
            {t('task.stop')}
          </Button>
        )}
      </div>
    </div>
  );
}

/** After the last message, once a task ended and the model may go on from it: whether it does is the user's to say */
export function GoOnAsk() {
  const ask = askedToGoOn.value;
  if (!ask) return null;
  const id = currentConv.value.id;
  const cost = ask.costUsd === undefined ? t('goOn.costUnknown') : t('goOn.cost', { cost: formatUsd(ask.costUsd) });
  return (
    <div role="group" aria-label={t('goOn.label')} class="rise mb-3 rounded-lg border border-accent bg-accent-soft p-3 text-sm">
      <p>{t('goOn.ask')}</p>
      <p class="mt-1 text-xs text-muted">{sentences(settings.value.goOnAfterTasks && t('goOn.limit', { n: formatNumber(MOST_BY_ITSELF) }), cost)}</p>
      <div class="mt-2 flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={() => void letGoOn(id)}>
          <Icon name="play" />
          {t('goOn.on')}
        </Button>
        {!settings.value.goOnAfterTasks && (
          <Button variant="outline" onClick={() => void letGoOn(id, true)}>
            <Icon name="check" />
            {t('goOn.always')}
          </Button>
        )}
        <Button variant="outline" onClick={() => void goOnLater(currentConv.value)}>
          <Icon name="x" />
          {t('goOn.later')}
        </Button>
      </div>
    </div>
  );
}

/** Where the model went on after a task: a line across the conversation, with what it was told */
export function WentOn({ m }: { m: MessageRecord }) {
  const [open, setOpen] = useState(false);
  const told = Object.entries(m.notes ?? {}).flatMap(([k, v]) => (isNotice(k) ? [v] : []));
  const line = (
    <>
      <Icon name="info" class="size-3.5" />
      {t('goOn.went')}
    </>
  );
  return (
    <div>
      <div class="flex items-center gap-2 text-xs text-muted">
        <span class="h-px flex-1 bg-glass-strong" />
        {told.length ? (
          <button type="button" class="flex items-center gap-1 rounded-md px-2 py-1 hover:bg-glass-strong" onClick={() => setOpen(!open)} aria-expanded={open}>
            {line}
            <Chevron open={open} />
          </button>
        ) : (
          <span class="flex items-center gap-1 px-2 py-1">{line}</span>
        )}
        <span class="h-px flex-1 bg-glass-strong" />
      </div>
      <Collapse open={open} class="pt-2">
        <pre class="rounded bg-glass p-2 text-xs break-words whitespace-pre-wrap">{told.join('\n')}</pre>
      </Collapse>
    </div>
  );
}

/**
 * While tasks of the open conversation run, or of none (started from a file whose view, which shows them, is not on
 * screen), one line above the input box: what waits for the user's approval first (its card may be out of view), then the tasks. It opens the list of them
 */
export function TaskLine() {
  const line = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const id = currentConv.value.id;
  const tasks = activeTasks.value.filter((x) => (x.conversationId ?? id) === id && !(x.from && fileShown(x.from.fileId)));
  const asks = Object.entries(pendingApprovals.value).flatMap(([callId, a]) => (a.conversationId === id ? [{ callId, messageId: a.messageId, view: toolViewFor(a.toolName), name: a.toolName }] : []));
  const none = !tasks.length;
  useEffect(() => {
    if (none) setOpen(false);
  }, [none]);
  const task = tasks[0];
  const ask = asks[0];
  if (none) return null;
  const nameOf = (a: (typeof asks)[number]) => a.view?.label?.(a.name) ?? a.name;
  const see = (show: () => unknown) => {
    setOpen(false);
    show();
  };
  const row = 'flex items-center gap-2 border-t border-line py-2 first:border-t-0';
  const seeButton = (show: () => unknown, name: string) => (
    <Button variant="outline" class="text-xs pointer-coarse:h-10" aria-label={t('task.seeOf', { name })} onClick={() => see(show)}>
      {t('task.see')}
    </Button>
  );
  return (
    <div class="mx-auto w-full max-w-[calc(48rem+2rem)] px-2 pb-1.5 sm:px-3 md:px-0">
      <button ref={line} type="button" class="glass rise flex min-h-9 w-full items-center gap-2 rounded-xl px-3 text-left text-xs transition-colors duration-200 hover:bg-glass-strong pointer-coarse:min-h-10" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Mark kind={ask ? 'approval' : 'task'} />
        <span class="min-w-0 flex-1 truncate">{ask ? t('task.asks', { name: nameOf(ask) }) : tasks.length > 1 ? t('task.many', { n: formatNumber(tasks.length) }) : task && taskViewFor(task.kind)?.doing()}</span>
        <span class="shrink-0 text-muted tabular-nums">{ask ? t('task.others', { n: formatNumber(tasks.length) }) : tasks.length === 1 && task && <Running id={task.id} startedAt={task.startedAt} />}</span>
        <Chevron open={open} />
      </button>
      {open && (
        <Popover anchor={line.current} onClose={() => setOpen(false)} role="dialog" label={t('task.list')} placement="top-start" autoFocus>
          <div class="max-w-[calc(100vw-2rem)] px-2 pb-1" style={{ width: `${(line.current?.offsetWidth ?? 0) - 14}px` }}>
            <h2 class="py-1.5 text-[13px] font-semibold text-ink-strong">{t('task.list')}</h2>
            {asks.map((a) => (
              <div key={a.callId} class={row}>
                <Icon name={a.view?.icon ?? 'wrench'} class="size-4 shrink-0" />
                <div class="min-w-0 flex-1">
                  <div class="truncate text-[13px] font-medium">{nameOf(a)}</div>
                  <div class="text-xs text-warn">{t('task.asking')}</div>
                </div>
                {seeButton(() => seeMessage(a.messageId), nameOf(a))}
              </div>
            ))}
            {tasks.map((x) => {
              const view = taskViewFor(x.kind);
              const name = `${view?.label() ?? x.kind} ${view?.summary(x) ?? ''}`;
              return (
                <div key={x.id} class={row}>
                  <Icon name={view?.icon ?? 'wrench'} class="size-4 shrink-0" />
                  <div class="min-w-0 flex-1">
                    <div class="truncate text-[13px] font-medium">{view?.label()}</div>
                    <div class="truncate text-xs text-muted">{view?.summary(x)}</div>
                    <div class="text-xs text-muted tabular-nums">
                      <Running id={x.id} startedAt={x.startedAt} />
                      {view?.stopNote?.(x) && t('task.between') + view.stopNote(x)}
                    </div>
                  </div>
                  {seeButton(() => (x.from ? openPane(x.from.fileId) : seeMessage(x.messageId ?? '')), name)}
                  <Button variant="outline" class="text-xs pointer-coarse:h-10" aria-label={t('task.stopOf', { name })} onClick={() => void stopTask(x.id)}>
                    <Icon name="stop" class="size-3.5" />
                    {t('task.stop')}
                  </Button>
                </div>
              );
            })}
          </div>
        </Popover>
      )}
    </div>
  );
}
