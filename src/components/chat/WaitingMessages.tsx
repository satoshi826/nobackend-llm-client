// What a message has that shows in the conversation but is not one of its messages yet (state/waiting.ts): when it goes,
// where only words can say it, and among its actions the ways to send it now and to take it back into the input box
import { pendingApprovals } from '../../state/approvals';
import { compacting } from '../../state/compaction';
import type { MessageRecord } from '../../lib/db/schema';
import { currentConv, shownWaiting } from '../../state/screen/open';
import { sendMessage, stopAndSend } from '../../state/generation';
import { reflow } from '../../state/screen/motion';
import { needsSetup } from '../../state/screen/setup';
import { pendingQuestions } from '../../state/questions';
import { composerFocus } from '../../state/screen/ui';
import { takeBack, turnOf } from '../../state/waiting';
import { touchDevice } from '../device';
import { Button, Icon, IconButton, cx } from '../ui';
import { t as tm } from '../messages';
import { t } from './messages';

/** held: not by itself, the user sends it again */
type Goes = 'next' | 'afterReply' | 'afterCompact' | 'held';

/** When what waits in a conversation goes; none: it is going */
export function whenItGoes(convId: string): Goes | undefined {
  const turn = turnOf(convId);
  if (!turn) return 'held';
  if (compacting.value.has(convId)) return 'afterCompact';
  if (turn === 'sending') return undefined;
  // Such an answer waits for the user, who may take the message for the reply it waits for
  const asks = [...Object.values(pendingApprovals.value), ...Object.values(pendingQuestions.value)].some((x) => x.conversationId === convId);
  return asks ? 'afterReply' : 'next';
}

/** At the next pause goes without saying: only screen readers are told */
export const WhenItGoes = ({ goes }: { goes: Goes }) => (
  <p role="status" class={goes === 'next' ? 'sr-only' : cx('text-right text-xs', goes === 'held' ? 'text-warn' : 'text-muted')}>
    {t(`waiting.${goes}`)}
  </p>
);

/** On a finger its target is 44 px high, over the space around it */
const REACH = 'relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2.5';

/** The button pressed goes: the focus moves to the input box. Not on touch, where the keyboard would come up over the answer */
const toInput = () => {
  if (!touchDevice) composerFocus.value++;
};

/** They go together, so the last of them has it */
export function SendNow({ m, goes }: { m: MessageRecord; goes: Goes }) {
  const id = m.conversationId;
  if (shownWaiting.value.at(-1)?.id !== m.id || goes === 'afterCompact') return null;
  if (goes === 'held')
    return (
      <Button
        class={REACH}
        onClick={() => {
          if (needsSetup()) return;
          void sendMessage(currentConv.value, { text: '', attachments: [] });
          toInput();
        }}
      >
        <Icon name="send" class="size-3.5" />
        {tm('msg.send')}
      </Button>
    );
  return (
    <IconButton
      label={t('waiting.stopAndSend')}
      class={cx(REACH, 'gap-0.5!')}
      disabled={turnOf(id) === 'now'}
      onClick={() => {
        stopAndSend(id);
        toInput();
      }}
    >
      <Icon name="stop" class="size-3.5" />
      <Icon name="send" class="size-3.5" />
    </IconButton>
  );
}

export const TakeBack = ({ m, text }: { m: MessageRecord; text: string }) => (
  <IconButton
    label={[t('waiting.takeBack'), text.slice(0, 40)].filter(Boolean).join(': ')}
    title={t('waiting.takeBack')}
    class={REACH}
    onClick={(e) => {
      reflow(e.currentTarget, () => void takeBack(m.conversationId, m.id));
      toInput();
    }}
  >
    <Icon name="edit" class="size-3.5" />
  </IconButton>
);
