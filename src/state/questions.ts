// Questions a model asks the user while its answer waits (ask_user): shown on the call's card until answered or stopped
import { signal } from '@preact/signals';
import { attend } from './attention';

/** A file shown with a question or an option, at the version it was asked with */
export interface AskedFile {
  fileId: string;
  at: number;
  /** Its path as the model named it */
  path: string;
}

export interface AskedOption {
  label: string;
  files: AskedFile[];
}

export interface AskedQuestion {
  question: string;
  files: AskedFile[];
  /** The model's recommendation first */
  options: AskedOption[];
}

/** The answer to one question: an option chosen (its index), or the user's own words */
export type Answer = { choice: number } | { text: string };

/** By tool call: the conversation of the answer that waits, what it asks, and the answer's way back (null: stopped) */
export const pendingQuestions = signal<Record<string, { conversationId: string; questions: AskedQuestion[]; answer(a: Answer[] | null): void }>>({});

/** Ask on the card of `toolCallId` in the conversation `convId`: the answers, one per question, or null when stopped */
export function askUser(convId: string, toolCallId: string, questions: AskedQuestion[], signal: AbortSignal): Promise<Answer[] | null> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(null);
    const answer = (a: Answer[] | null) => {
      const { [toolCallId]: _, ...rest } = pendingQuestions.value;
      pendingQuestions.value = rest;
      signal.removeEventListener('abort', stop);
      resolve(a);
    };
    const stop = () => answer(null);
    signal.addEventListener('abort', stop, { once: true });
    pendingQuestions.value = { ...pendingQuestions.value, [toolCallId]: { conversationId: convId, questions, answer } };
    attend(convId, 'question');
  });
}
