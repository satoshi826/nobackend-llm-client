import type { Tool } from '../../../lib/tools/types';
import { TranslatedError } from '../../../lib/i18n';
import { fieldsOf, finiteOf, listOf, stringOf, stringsOf } from '../../../lib/parse';
import { args, array, object, optional, string } from '../../../lib/tools/args';
import type { Answer, AskedFile, AskedQuestion } from '../../../state/questions';
import { t } from '../messages';
import type { ToolContext } from './context';
import { ASK_USER } from './names';

const LIMITS = { questions: [1, 4], options: [2, 4] } as const;

const FILES = optional(array(string(), { description: 'Optional. Paths of files to show with it, as cards.' }));

/** What the card shows once answered, and what an older answer's card reads back */
export interface AskDetails {
  questions: AskedQuestion[];
  /** null: stopped before the user answered */
  answers: Answer[] | null;
  /** The files the user changed before answering (their paths as the model named them) */
  changed: string[];
}

/**
 * ask_user: questions for the user, each with options (the model's recommendation first) and always the user's own
 * words; files shown with a question or an option as cards. The answer is the call's result: the turn waits for it.
 * Deferred (lib/tools/deferred.ts): until a model loads or calls it, a request carries only its line
 */
export function askTool(c: ToolContext): Tool<{ questions: { question: string; files: string[]; options: { label: string; files: string[] }[] }[] }> {
  const a = args(ASK_USER, {
    questions: array(
      object({
        question: string({ description: 'The question, making sense on its own.' }),
        files: FILES,
        options: array(object({ label: string({ description: 'The option, short.' }), files: FILES }), { maxItems: LIMITS.options[1], description: `${LIMITS.options[0]} to ${LIMITS.options[1]} options, your recommendation first.` })
      }),
      { maxItems: LIMITS.questions[1] }
    )
  });
  /** A file shown with a question, at its current version, else why it cannot be shown */
  const shown = async (path: string): Promise<AskedFile> => {
    const found = await c.find(path, 'read');
    if (found.store === 'skill') throw new TranslatedError(() => t('tool.askSkillFile', { path }));
    return { fileId: found.file.id, at: found.file.current.at, path };
  };
  return {
    name: ASK_USER,
    label: t('tool.askUser'),
    deferred: 'ask the user to choose, showing files as cards',
    description: `Ask the user and wait for the answer. Use it only for a choice that is theirs to make (taste, direction, a fork that is costly to undo); decide anything you can decide yourself, and say what you chose. ${LIMITS.questions[0]} to ${LIMITS.questions[1]} questions, ${LIMITS.options[0]} to ${LIMITS.options[1]} options each, your recommendation first; the user can always answer in their own words instead. Attach files to a question or an option to show them as cards (alternatives side by side). If the user changes an attached file before answering, the answer says so.`,
    parameters: a.schema,
    risk: 'read',
    defaultPermission: 'allow',
    // The question is the asking: the app does not ask again before it
    confirmsItself: true,
    summarize: (i) => i.questions.map((q) => q.question).join(' / '),
    prepare(raw) {
      const questions = a.parse(raw).questions.map((q) => ({ question: q.question.trim(), files: q.files ?? [], options: q.options.map((o) => ({ label: o.label.trim(), files: o.files ?? [] })) }));
      const [qMin, qMax] = LIMITS.questions;
      const [oMin, oMax] = LIMITS.options;
      if (questions.length < qMin || questions.length > qMax) throw new TranslatedError(() => t('tool.askQuestions', { min: String(qMin), max: String(qMax) }));
      questions.forEach((q, i) => {
        if (!q.question) throw new TranslatedError(() => t('tool.askEmpty', { n: String(i + 1) }));
        if (q.options.length < oMin || q.options.length > oMax || q.options.some((o) => !o.label)) throw new TranslatedError(() => t('tool.askOptions', { n: String(i + 1), min: String(oMin), max: String(oMax) }));
      });
      return { questions };
    },
    async execute(i, ctx) {
      const asked: AskedQuestion[] = [];
      for (const q of i.questions)
        asked.push({
          question: q.question,
          files: await Promise.all(q.files.map(shown)),
          options: await Promise.all(q.options.map(async (o) => ({ label: o.label, files: await Promise.all(o.files.map(shown)) })))
        });
      const files = asked.flatMap((q) => [...q.files, ...q.options.flatMap((o) => o.files)]);
      // Pictures of what has none yet, for the cards; the question does not wait for them
      for (const f of new Set(files.map((x) => x.fileId))) void c.deps.picture(f).catch(() => {});
      const answers = await c.deps.askUser(ctx.toolCallId, asked, ctx.signal);
      const changed: string[] = [];
      for (const f of files) {
        if (changed.includes(f.path)) continue;
        const now = await c.find(f.path, 'read').catch(() => undefined);
        if (now?.store !== 'work' || now.file.id !== f.fileId || now.file.current.at !== f.at) changed.push(f.path);
      }
      const details: AskDetails = { questions: asked, answers, changed };
      if (!answers) return { content: 'The user did not answer: the answer was stopped.', details, isError: true };
      const lines = asked.map((q, n) => {
        const ans = answers[n];
        const said = !ans ? 'no answer' : 'text' in ans ? `in their own words: ${JSON.stringify(ans.text)}` : `${JSON.stringify(q.options[ans.choice]?.label ?? '')}${ans.choice === 0 ? ' (your recommendation)' : ''}`;
        return `${n + 1}. ${JSON.stringify(q.question)} → ${said}`;
      });
      const after = changed.length ? `\n\nThe user changed these files before answering; read them again before going on: ${changed.join(', ')}` : '';
      return { content: `The user answered:\n${lines.join('\n')}${after}`, details };
    }
  };
}

const fileOf = (v: unknown): AskedFile | undefined => {
  const f = fieldsOf(v);
  const [fileId, at, path] = [stringOf(f.fileId), finiteOf(f.at), stringOf(f.path)];
  return fileId && at !== undefined && path !== undefined ? { fileId, at, path } : undefined;
};
const filesOf = (v: unknown) => listOf(v).flatMap((x) => fileOf(x) ?? []);
const answerOf = (v: unknown): Answer | undefined => {
  const f = fieldsOf(v);
  const [choice, text] = [finiteOf(f.choice), stringOf(f.text)];
  return choice !== undefined ? { choice } : text !== undefined ? { text } : undefined;
};

/** A stored call's AskDetails (uiDetails), when it holds them */
export function parseAskDetails(v: unknown): AskDetails | undefined {
  const d = fieldsOf(v);
  if (!Array.isArray(d.questions)) return undefined;
  const questions = listOf(d.questions).map((x) => {
    const q = fieldsOf(x);
    return { question: stringOf(q.question) ?? '', files: filesOf(q.files), options: listOf(q.options).map((o) => ({ label: stringOf(fieldsOf(o).label) ?? '', files: filesOf(fieldsOf(o).files) })) };
  });
  return { questions, answers: Array.isArray(d.answers) ? listOf(d.answers).map((x) => answerOf(x) ?? { text: '' }) : null, changed: stringsOf(d.changed) };
}
