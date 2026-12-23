// What goes on in a conversation, as one small mark: an approval it waits for (it needs the user, so it comes first), an
// answer being written, or a task. Beside its title in the list, and on the button that opens the list on a phone (any
// conversation's)
import { useComputed } from '@preact/signals';
import { pendingApprovals } from '../state/approvals';
import { runs } from '../state/runs';
import { activeTasks } from '../state/tasks';
import { cx } from './ui';
import { t } from './messages';

type Kind = 'approval' | 'answer' | 'task';

const LABEL = { approval: 'side.approval', answer: 'side.generating', task: 'side.task' } as const;

/** Its shape alone; label: what it says where no text beside it does */
export function Mark({ kind, label, class: className }: { kind: Kind; label?: string; class?: string }) {
  return (
    <span
      class={cx('shrink-0 rounded-full', kind === 'task' ? 'size-2 border-2 border-accent motion-safe:animate-pulse' : kind === 'approval' ? 'size-1.5 bg-warn' : 'size-1.5 bg-accent motion-safe:animate-pulse', className)}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    />
  );
}

/** convId: one conversation's; none: any's */
export function LiveMark({ convId, class: className }: { convId?: string; class?: string }) {
  const kind = useComputed((): Kind | null => {
    const here = (id: string | undefined) => convId === undefined || id === convId;
    if (Object.values(pendingApprovals.value).some((a) => here(a.conversationId))) return 'approval';
    if ([...runs.value.keys()].some(here)) return 'answer';
    return activeTasks.value.some((x) => here(x.conversationId)) ? 'task' : null;
  }).value;
  return kind && <Mark kind={kind} label={t(LABEL[kind])} class={className} />;
}
