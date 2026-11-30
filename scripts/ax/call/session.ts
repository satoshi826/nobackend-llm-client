// An AX tester's calls run by the app (npm run ax:call): a scene set up as scripts/ax/scenes.ts sets it up, then one
// reply in which the model makes the session's calls in turn, each run by the real tool (the argument check, prepare,
// plan, approval, execute) with the app's default settings, and its result read from the next request, as the model
// gets it. What the app would ask the user is answered here (yes, unless the step says no), and the web answers from
// fixtures.ts. The callers load the features (src/features) first.
import { effect } from '@preact/signals';
import type { ApprovalRequest } from '../../../src/lib/chat/runner';
import type { FetchMiss } from '../../../src/lib/fetcher/miss';
import type { Tool } from '../../../src/lib/tools/types';
import { SERVICES } from '../../../src/lib/tools/services';
import { joinUrl } from '../../../src/lib/providers/openai-compatible';
import type { Transport } from '../../../src/lib/providers/types';
import { currentId, messages, showMessage } from '../../../src/state/conversations';
import { fetchFromWeb, fetchRequest } from '../../../src/state/fetch-page';
import { checkFetch } from '../../../src/state/fetch-check';
import { permissionOf } from '../../../src/state/tool-registry';
import { saveQuestions } from '../../../src/features/files/state/saving';
import { answer, call, reply, SCENES, setUpScene, type WireMessage, type WireTool } from '../scenes';
import { fetchFixture, searchFixture } from './fixtures';

/** A call the tester makes, and how the user answers what the app asks about it */
export interface Step {
  name: string;
  /** Its arguments, or their JSON as the model would write it */
  arguments: unknown;
  /** The user declines the approval card, or the fetch page's question */
  decline?: boolean;
  /** The user saves none of the files run_javascript wrote (else all of them) */
  noSave?: boolean;
}

/** What came of a call */
export interface StepResult {
  /** What the app asked the user while the call ran, and the answer */
  asked: string[];
  /** What the model gets back; none when the reply ended before this call */
  result?: { content: string; isError: boolean };
  /** How the tools sent with the next request differ from the ones sent with this call */
  tools?: { added: WireTool[]; changed: WireTool[]; removed: string[] };
}

/** A message the model reads, as text; an image is named, its data left out */
function textOf(m: WireMessage): string {
  if (typeof m.content === 'string') return m.content;
  return (m.content ?? []).map((p) => (p.type === 'text' ? p.text! : `[${p.type}: ${p.image_url?.url.split(',')[0] ?? ''}]`)).join('\n');
}

/** A plan for an approval card, short: its strings cut, functions (text loaded when the card opens) left out */
function brief(plan: unknown): string {
  const s = JSON.stringify(plan, (_k, v) => (typeof v === 'string' && v.length > 120 ? `${v.slice(0, 120)}… (${v.length} chars)` : v));
  return s === undefined ? 'none' : s.length > 600 ? `${s.slice(0, 600)}…` : s;
}

/** The tools' services: Tavily's search answers from the fixtures; nothing else is reached */
const services: Transport = {
  async fetch(url, init) {
    if (String(url) === joinUrl(SERVICES.tavily.baseUrl, 'search')) {
      const { query } = JSON.parse(String(init.body)) as { query: string };
      return new Response(JSON.stringify({ results: searchFixture(query) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new TypeError('Failed to fetch');
  }
};

/** Run a session's calls in a scene, the user's last message saying `request` (else [REQUEST]); one result per call */
export async function runSession(sceneName: string, steps: Step[], request?: string): Promise<StepResult[]> {
  const scene = SCENES.find((s) => s.name === sceneName);
  if (!scene) throw new Error(`No scene ${sceneName}: ${SCENES.map((s) => s.name).join(', ')}`);
  const set = await setUpScene(scene);
  const { conv } = set;
  const last = set.history.at(-1)!;
  const history = request === undefined ? set.history : [...set.history.slice(0, -1), { ...last, parts: [{ type: 'text' as const, text: request }] }];
  // Open, as the user has it while the reply is written (what the tools read of the reply so far comes from there)
  currentId.value = conv.id;
  messages.value = history;
  const out: StepResult[] = steps.map(() => ({ asked: [] }));
  const callId = (i: number) => `ax_${i + 1}`;
  // The call running now: the one the last request was answered with
  let now = -1;
  const ask = (line: string) => out[now]?.asked.push(line);

  // The fetch page asks the user before each fetch, and gets the address from the fixtures
  const stopFetch = effect(() => {
    const req = fetchRequest.value;
    if (!req) return;
    const step = steps[now];
    const warn = req.check ? ` (an address the model put together: the page marks its new parts${req.check.match ? ' and warns that they hold text of the conversation' : ''})` : '';
    ask(`The fetch page asked the user whether to ${req.mode === 'save' ? 'save' : 'read'} ${req.url}${warn}; the user ${step?.decline ? 'declined' : 'allowed it'}.`);
    const got = step?.decline ? ({ miss: 'declined' } as FetchMiss) : fetchFixture(req.url);
    queueMicrotask(() => req.done(got));
  });
  // run_javascript asks which of the files it wrote to save
  const stopSave = effect(() => {
    for (const [id, q] of Object.entries(saveQuestions.value)) {
      const step = steps[Number(id.slice(3)) - 1];
      ask(`The card asked the user which files to save: ${q.files.map((f) => f.path).join(', ')}; the user ${step?.noSave ? 'saved none' : 'saved all of them'}.`);
      queueMicrotask(() => q.answer(step?.noSave ? null : q.files.map((f) => f.path)));
    }
  });
  // fetch_url's answer is written by a separate reader model, which is not run here: the page is fetched as the tool
  // fetches it (the fetch page's question, a failure as the tool reports it), and its beginning is given in place of
  // the reader's answer, marked as such
  const standIn = (t: Tool): Tool =>
    t.name !== 'fetch_url'
      ? t
      : {
          ...t,
          async execute(i: { url: string; prompt: string }, ctx) {
            const got = await fetchFromWeb(i.url, 'read', ctx.signal, await checkFetch(i.url, conv, history));
            const text = new TextDecoder().decode(got.data);
            return { content: `[Not run in ax:call: fetch_url's answer is written by a separate reader model. The page it would read (${got.mime}) begins:]\n\n${text.slice(0, 3000)}` };
          }
        };
  async function requestApproval(req: ApprovalRequest) {
    const step = steps[Number(req.toolCallId.slice(3)) - 1];
    ask(`An approval card was shown to the user (${req.tool.label}; plan: ${brief(req.plan)}); the user ${step?.decline ? 'declined' : 'approved'}.`);
    return { approved: !step?.decline };
  }

  try {
    const answers = [...steps.map((s, i) => call(callId(i), s.name, s.arguments)), answer('Done.')];
    const { message, requests } = await reply(conv, history, answers, {
      permissionFor: permissionOf,
      requestApproval,
      onUpdate: showMessage,
      toolTransport: services,
      tool: standIn,
      onRequest: (_body, n) => {
        now = n;
      }
    });
    for (const [i, step] of out.entries()) {
      // The results come after the model's message with the call, at the end of the next request
      const next = requests[i + 1];
      const part = message.parts.find((p) => p.type === 'tool' && p.toolCallId === callId(i));
      if (!next || !part || part.type !== 'tool') continue;
      const results = next.messages.slice(next.messages.findLastIndex((m) => m.role === 'assistant') + 1);
      step.result = { content: results.map(textOf).join('\n\n'), isError: part.state === 'output-error' || part.state === 'output-denied' };
      const before = new Map((requests[i].tools ?? []).map((t) => [t.function.name, JSON.stringify(t)]));
      const after = next.tools ?? [];
      const tools = {
        added: after.filter((t) => !before.has(t.function.name)),
        changed: after.filter((t) => before.has(t.function.name) && before.get(t.function.name) !== JSON.stringify(t)),
        removed: [...before.keys()].filter((n) => !after.some((t) => t.function.name === n))
      };
      if (tools.added.length || tools.changed.length || tools.removed.length) step.tools = tools;
    }
    return out;
  } finally {
    stopFetch();
    stopSave();
  }
}

/** A call's result as the tester reads it */
export function formatStep(n: number, step: Pick<Step, 'name'>, r: StepResult): string {
  const lines = [`## Call ${n}: ${step.name}`, ...r.asked.map((a) => `[app] ${a}`)];
  if (!r.result) lines.push('[app] The reply had ended before this call (the same call three times ends it): the model gets no result.');
  else lines.push(`Result${r.result.isError ? ' (isError: true)' : ''}:`, r.result.content);
  if (r.tools) {
    const def = (t: WireTool) => JSON.stringify(t.function);
    if (r.tools.removed.length) lines.push(`[app] From the next request on, these tools are no longer sent: ${r.tools.removed.join(', ')}.`);
    if (r.tools.added.length) lines.push(`[app] From the next request on, these tools are also sent:`, ...r.tools.added.map(def));
    if (r.tools.changed.length) lines.push(`[app] From the next request on, these tools are sent with new definitions:`, ...r.tools.changed.map(def));
  }
  return lines.join('\n');
}
