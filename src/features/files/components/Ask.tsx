// On ask_user's card: the model's questions while the answer waits for them, each with its options (the model's
// recommendation first, files shown as pictures side by side) and the user's own words; once answered, what was
// answered. Loaded when a card first shows one; precached, as a conversation shows its answers offline too
import { useState } from 'preact/hooks';
import type { ToolPart } from '../../../components/extensions';
import { Badge, Button, cx, Icon, TextField } from '../../../components/ui';
import { openPreview } from '../../../state/preview';
import { pendingQuestions, type Answer, type AskedFile, type AskedQuestion } from '../../../state/questions';
import { parseAskDetails } from '../tools';
import { FileShown, FileThumb } from './Changes';
import { t } from '../messages';

export function AskDetail({ p, live }: { p: ToolPart; live: boolean }) {
  const pending = live ? pendingQuestions.value[p.toolCallId] : undefined;
  if (pending) return <Questions questions={pending.questions} onAnswer={pending.answer} />;
  const d = parseAskDetails(p.uiDetails);
  if (!d?.answers) return null;
  const answers = d.answers;
  return (
    <div class="flex flex-col gap-1.5 border-t border-line px-3 py-2">
      {d.questions.map((q, i) => {
        const a = answers[i];
        return (
          <div key={i}>
            <p class="text-muted">{q.question}</p>
            <p class="text-ink">{!a ? '' : 'text' in a ? a.text : (q.options[a.choice]?.label ?? '')}</p>
          </div>
        );
      })}
      {d.changed.length > 0 && <p class="text-muted">{t('ask.changed', { files: d.changed.join(', ') })}</p>}
    </div>
  );
}

function Questions({ questions, onAnswer }: { questions: AskedQuestion[]; onAnswer(a: Answer[]): void }) {
  const [answers, setAnswers] = useState<(Answer | undefined)[]>(() => questions.map(() => undefined));
  const set = (i: number, a: Answer | undefined) => setAnswers(answers.map((x, k) => (k === i ? a : x)));
  const complete = answers.every((a) => a !== undefined);
  return (
    <div class="flex flex-col gap-4 border-t border-accent bg-accent-soft px-3 py-3">
      {questions.map((q, i) => (
        <Question key={i} q={q} answer={answers[i]} onAnswer={(a) => set(i, a)} />
      ))}
      <div class="flex justify-end">
        <Button variant="primary" class="px-4 py-2" disabled={!complete} onClick={() => onAnswer(answers.flatMap((a) => a ?? []))}>
          {t('ask.send')}
        </Button>
      </div>
    </div>
  );
}

function Question({ q, answer, onAnswer }: { q: AskedQuestion; answer: Answer | undefined; onAnswer(a: Answer | undefined): void }) {
  const pictured = q.options.some((o) => o.files.length > 0);
  const chosen = answer && 'choice' in answer ? answer.choice : undefined;
  return (
    <fieldset class="flex min-w-0 flex-col gap-2">
      <legend class="mb-2 text-sm font-medium text-ink-strong">{q.question}</legend>
      {q.files.map((f) => (
        <FileShown key={f.fileId} fileId={f.fileId} at={f.at} label={f.path} />
      ))}
      <div class={pictured ? 'grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]' : 'flex flex-wrap gap-2'}>
        {q.options.map((o, k) => {
          const on = chosen === k;
          const label = (
            <span class={cx('flex min-w-0 gap-1.5', pictured ? 'flex-col items-start' : 'items-center')}>
              <span class="min-w-0 text-sm break-words text-ink">{o.label}</span>
              {k === 0 && <Badge>{t('ask.recommended')}</Badge>}
            </span>
          );
          return pictured ? (
            <div key={k} class={cx('relative flex min-w-0 flex-col gap-1.5 rounded-xl border bg-glass p-1.5', on ? 'border-accent ring-1 ring-accent' : 'border-line')}>
              <button type="button" class="flex min-w-0 flex-col gap-1.5 text-left" aria-pressed={on} onClick={() => onAnswer({ choice: k })}>
                <span class="grid aspect-[4/3] w-full place-items-center overflow-hidden rounded-lg border border-line bg-glass-strong">{o.files[0] ? <FileThumb fileId={o.files[0].fileId} at={o.files[0].at} /> : <Icon name="file" class="size-6 text-muted" />}</span>
                {label}
              </button>
              <Opens files={o.files} />
            </div>
          ) : (
            <button
              key={k}
              type="button"
              class={cx('rounded-full border px-3 py-1.5 text-left', on ? 'border-accent bg-glass-strong ring-1 ring-accent' : 'border-line bg-glass hover:border-line-strong')}
              aria-pressed={on}
              onClick={() => onAnswer({ choice: k })}
            >
              {label}
            </button>
          );
        })}
      </div>
      <TextField
        compact
        value={answer && 'text' in answer ? answer.text : ''}
        placeholder={t('ask.own')}
        aria-label={t('ask.ownLabel', { question: q.question })}
        onInput={(e) => {
          const text = e.currentTarget.value;
          onAnswer(text.trim() ? { text } : undefined);
        }}
      />
    </fieldset>
  );
}

/** Open an option's files to look at them closely (the first is its picture) */
function Opens({ files }: { files: AskedFile[] }) {
  if (!files.length) return null;
  return (
    <button
      type="button"
      class="absolute top-2.5 right-2.5 grid size-7 place-items-center rounded-full border border-line bg-glass-strong text-ink hover:border-line-strong"
      aria-label={t('change.open', { name: files.map((f) => f.path).join(', ') })}
      onClick={() => openPreview(files.map((f) => ({ fileId: f.fileId })))}
    >
      <Icon name="expand" class="size-3.5" />
    </button>
  );
}
