// The messages the user sent that are not in the conversation yet (state/waiting.ts), at the top of the input box: when
// they go, and each with a way back into the text field
import { pendingApprovals } from '../../state/approvals';
import { compacting } from '../../state/compaction';
import { currentConv } from '../../state/screen/open';
import { namesIn } from '../../state/drafts';
import { stopAndSend } from '../../state/generation';
import { reflow } from '../../state/screen/motion';
import { pendingQuestions } from '../../state/questions';
import { composerFocus } from '../../state/screen/ui';
import { takeBack, turnOf } from '../../state/waiting';
import type { Draft } from '../../lib/db/schema';
import { touchDevice } from '../device';
import { Button, Icon, IconButton, cx } from '../ui';
import { t } from './messages';

export function WaitingMessages() {
  const { id, waiting: list = [] } = currentConv.value;
  const turn = turnOf(id);
  const compacts = compacting.value.has(id);
  // Being saved as messages: they show in the conversation in a moment
  if (!list.length || (turn === 'sending' && !compacts)) return null;
  // Such an answer waits for the user, who may take the message for the reply it waits for
  const asks = [...Object.values(pendingApprovals.value), ...Object.values(pendingQuestions.value)].some((x) => x.conversationId === id);
  return (
    <div class="rise border-b border-line px-3 py-2" data-reflow-frame>
      <div class="flex min-h-9 items-center gap-2 text-xs pointer-coarse:min-h-10">
        <p role="status" class={cx('min-w-0 flex-1', turn ? 'text-muted' : 'text-warn')}>
          {t(!turn ? 'waiting.held' : compacts ? 'waiting.afterCompact' : asks ? 'waiting.afterReply' : 'waiting.next')}
        </p>
        {(turn === 'next' || turn === 'now') && (
          <Button variant="outline" class="shrink-0 text-xs pointer-coarse:h-10" disabled={turn === 'now'} onClick={() => stopAndSend(id)}>
            {t('waiting.stopAndSend')}
          </Button>
        )}
      </div>
      <ul class="-mr-3 max-h-40 overflow-y-auto overscroll-contain pr-3">
        {list.map((d, i) => (
          <Row key={i} convId={id} d={d} />
        ))}
      </ul>
    </div>
  );
}

function Row({ convId, d }: { convId: string; d: Draft }) {
  const beside = namesIn(d);
  return (
    <li data-reflow class="rise flex items-start gap-1">
      <div class="min-w-0 flex-1 py-1 text-[13px] leading-5">
        {d.text.trim() && <p class="line-clamp-2 break-words whitespace-pre-wrap text-ink">{d.text.trim()}</p>}
        {beside && (
          <p class="flex items-center gap-1 text-xs text-muted">
            <Icon name={d.attachments.length ? 'paperclip' : 'book'} class="size-3 shrink-0" />
            <span class="truncate">{beside}</span>
          </p>
        )}
      </div>
      <IconButton
        label={`${t('waiting.takeBack')}: ${(d.text.trim() || beside).slice(0, 40)}`}
        title={t('waiting.takeBack')}
        class="shrink-0"
        onClick={(e) => {
          reflow(e.currentTarget, () => void takeBack(convId, d));
          // On touch the keyboard would come up over the answer
          if (!touchDevice) composerFocus.value++;
        }}
      >
        <Icon name="edit" class="size-3.5" />
      </IconButton>
    </li>
  );
}
