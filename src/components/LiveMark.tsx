// What goes on in a conversation, as one small mark (ui's Mark): an approval it waits for (it needs the user, so it
// comes first), an answer being written, or a task. Beside its title in the list, and on the button that opens the list
// on a phone (any conversation's)
import { useComputed } from '@preact/signals';
import { pendingApprovals } from '../state/approvals';
import { runs } from '../state/runs';
import { activeTasks } from '../state/tasks';
import { Mark, type Live } from './ui';
import { t } from './messages';

const LABEL = { approval: 'side.approval', answer: 'side.generating', task: 'side.task' } as const;

/** convId: one conversation's; none: any's */
export function LiveMark({ convId, class: className }: { convId?: string; class?: string }) {
  const kind = useComputed((): Live | null => {
    const here = (id: string | undefined) => convId === undefined || id === convId;
    if (Object.values(pendingApprovals.value).some((a) => here(a.conversationId))) return 'approval';
    if ([...runs.value.keys()].some(here)) return 'answer';
    return activeTasks.value.some((x) => here(x.conversationId)) ? 'task' : null;
  }).value;
  return kind && <Mark kind={kind} label={t(LABEL[kind])} class={className} />;
}
