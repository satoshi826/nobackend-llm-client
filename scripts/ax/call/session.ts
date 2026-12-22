// An AX tester's calls run by the app (npm run ax:call): a scene set up as scripts/ax/scenes.ts sets it up, then a
// reply per turn in which the model makes the turn's calls in order, each run by the real tool (the argument check,
// prepare, plan, approval, execute) with the app's default settings, and its result read from the next request, as the
// model gets it. What the app would ask the user is answered here (yes, unless the step says no), and the web answers
// from fixtures.ts. The callers load the features (src/features) first.
import { effect } from '@preact/signals';
import type { ApprovalRequest } from '../../../src/lib/chat/runner';
import { estimateTokens } from '../../../src/lib/chat/context';
import { allFiles, allFolders, ensureCatalog, folderPath } from '../../../src/lib/db/catalog';
import { readBytes, readText } from '../../../src/lib/db/files';
import type { MessageRecord } from '../../../src/lib/db/schema';
import { fieldsOf, stringOf } from '../../../src/lib/parse';
import { serializeSkillMd } from '../../../src/lib/skills/skill';
import type { Tool } from '../../../src/lib/tools/types';
import { SERVICES } from '../../../src/lib/tools/services';
import { joinUrl } from '../../../src/lib/providers/send';
import type { Transport } from '../../../src/lib/providers/types';
import { conversations, currentId, messages, showMessage, shownId } from '../../../src/state/conversations';
import { fetchFromWeb, fetchRequest, type FetchAnswer } from '../../../src/state/fetch-page';
import { permissionOf } from '../../../src/state/tool-registry';
import { siteQuestions } from '../../../src/features/files/state/sites';
import { allSkills, readSkillFile, skillFileList, skills } from '../../../src/features/skills/state';
import { answer, call, reply, SCENES, setUpScene, userMessage, type WireBody, type WireMessage, type WireTool } from '../scenes';
import { fetchFixture, searchFixture } from './fixtures';

/** A call the tester makes, and how the user answers what the app asks about it */
export interface Step {
  name: string;
  /** Its arguments, or their JSON as the model would write it */
  arguments: unknown;
  /** The user declines the approval card, or the fetch page's question */
  decline?: boolean;
}

/** A turn of the conversation: the user's message (the first in place of the scene's [REQUEST]), the calls, the answer */
export interface Turn {
  request?: string;
  steps: Step[];
  /** The model's answer in text that ends the turn (else "Done.") */
  answer?: string;
}

/** What came of a call */
export interface StepResult {
  /** What the app asked the user while the call ran, and the answer */
  asked: string[];
  /** What the model gets back; none when the reply ended before this call */
  result?: { content: string; isError: boolean };
  /** The images the model is shown with the result (data: URLs), in the order content names them */
  images?: string[];
  /** How the tools sent with the next request differ from the ones sent with this call */
  tools?: { added: WireTool[]; changed: WireTool[]; removed: string[] };
}

/** A file as a scenario's check sees it: a text file's text, else its type and size (and a model's data, base64) */
export interface FileState {
  mime: string;
  bytes: number;
  text?: string;
  /** A .bin's or .glb's bytes in base64, for a check that reads a model's accessors */
  data?: string;
  /** A PNG's or JPEG's size in px */
  size?: [width: number, height: number];
}

/** The size a PNG's or JPEG's header gives */
async function imageSize(id: string, mime: string): Promise<{ size: [number, number] } | Record<string, never>> {
  if (mime !== 'image/png' && mime !== 'image/jpeg') return {};
  const buffer = await (await readBytes(id))?.arrayBuffer();
  if (!buffer || buffer.byteLength < 24) return {};
  const view = new DataView(buffer);
  if (view.getUint32(0) === 0x89504e47) return { size: [view.getUint32(16), view.getUint32(20)] };
  for (let at = 2; at + 9 < view.byteLength; at += 2 + view.getUint16(at + 2)) {
    const marker = view.getUint16(at);
    if (marker >= 0xffc0 && marker <= 0xffc2) return { size: [view.getUint16(at + 7), view.getUint16(at + 5)] };
  }
  return {};
}

/** The bytes of a .bin or .glb, in base64 */
async function modelData(id: string, path: string): Promise<{ data: string } | Record<string, never>> {
  if (!/\.(bin|glb)$/i.test(path)) return {};
  const blob = await readBytes(id);
  if (!blob) return {};
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { data: btoa(binary) };
}
/** Files by path: the app's by their path in the whole app ('sales-report/notes.md'), the skills' by their model path ('/skills/csv-report/SKILL.md') */
export type Files = Record<string, FileState>;

/** A call and what came of it, as a scenario's check sees it */
export interface CallRecord {
  name: string;
  /** Its arguments (parsed, when the model wrote JSON) */
  arguments: unknown;
  result?: { content: string; isError: boolean };
  asked: string[];
}

/** What a session left, for a scenario's check (scripts/ax/scenarios.ts) */
export interface AxState {
  /** The files as the scene has them, before any call */
  before: Files;
  /** Each turn's calls, the files and folders after it (a folder's path ends in '/'), and its answer */
  turns: { calls: CallRecord[]; files: Files; folders: string[]; answer?: string }[];
  /** The tools the first request sent */
  offered: string[];
  /** The conversation's working folder at the end ('click-counter/') */
  workDir?: string;
  /** The requests sent, and the tokens they carried in all (estimated as the app estimates them) */
  tokens: { requests: number; sent: number };
}

/** The files of the app and of the skills now */
async function filesNow(): Promise<Files> {
  await ensureCatalog();
  const out: [string, FileState][] = [];
  for (const f of allFiles()) out.push([f.path, { mime: f.mime, bytes: f.bytes, ...(f.kind === 'text' ? { text: await readText(f.id) } : { ...(await modelData(f.id, f.path)), ...(await imageSize(f.id, f.mime)) }) }]);
  for (const s of allSkills.value) {
    const md = serializeSkillMd(s);
    out.push([`/skills/${s.name}/SKILL.md`, { mime: 'text/markdown', bytes: new TextEncoder().encode(md).length, text: md }]);
    if (!skills.value.includes(s)) continue;
    for (const f of await skillFileList(s.id)) {
      const data = await readSkillFile(s.id, f.path);
      out.push([`/skills/${s.name}/${f.path}`, { mime: f.mime, bytes: f.bytes, ...(typeof data === 'string' ? { text: data } : {}) }]);
    }
  }
  return Object.fromEntries(out.sort(([a], [b]) => a.localeCompare(b)));
}

/** A message the model reads, as text; an image is named, its data left out */
function textOf(m: WireMessage): string {
  if (typeof m.content === 'string') return m.content;
  return (m.content ?? []).map((p) => (p.type === 'text' ? p.text : `[${p.type}: ${p.type === 'image_url' ? p.image_url.url.split(',')[0] : ''}]`)).join('\n');
}

/** The tokens a request carries, estimated as scripts/ax/view/ estimates them */
const tokensOf = (b: WireBody) =>
  (b.tools ?? []).reduce((n, t) => n + estimateTokens(JSON.stringify(t.function)), 0) +
  b.messages.reduce((n, m) => n + estimateTokens(textOf(m)) + (m.tool_calls ?? []).reduce((k, c) => k + estimateTokens(c.function.arguments), 0), 0);

/** A plan for an approval card, short: its strings cut, functions (text loaded when the card opens) left out */
function brief(plan: unknown): string {
  const s = JSON.stringify(plan, (_k, v: unknown) => (typeof v === 'string' && v.length > 120 ? `${v.slice(0, 120)}… (${v.length} chars)` : v));
  return s === undefined ? 'none' : s.length > 600 ? `${s.slice(0, 600)}…` : s;
}

/** Arguments as the model wrote them: parsed when they are JSON */
function parsed(args: unknown): unknown {
  if (typeof args !== 'string') return args;
  try {
    return JSON.parse(args);
  } catch {
    return args;
  }
}

/** The tools' services: Tavily's search answers from the fixtures; nothing else is reached */
const services: Transport = {
  async fetch(url, init) {
    const tavily = SERVICES.tavily;
    if (String(url) === joinUrl(tavily.baseUrl, 'search')) {
      const query = stringOf(fieldsOf(JSON.parse(String(init.body))).query);
      if (query === undefined) throw new Error('The search request has no query');
      return new Response(JSON.stringify({ results: searchFixture(query) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new TypeError('Failed to fetch');
  }
};

/**
 * Run a session's turns in a scene: one result per call (of all turns, in order), and what the session left for a
 * scenario's check
 */
export async function runSession(sceneName: string, turns: Turn[]): Promise<{ results: StepResult[]; state: AxState }> {
  const scene = SCENES.find((s) => s.name === sceneName);
  if (!scene) throw new Error(`No scene ${sceneName}: ${SCENES.map((s) => s.name).join(', ')}`);
  const set = await setUpScene(scene);
  const cid = set.conv.id;
  const request = turns[0]?.request;
  let history: MessageRecord[] = set.history;
  if (request !== undefined) {
    const last = set.history.at(-1);
    if (!last) throw new Error(`The scene ${sceneName} has no [REQUEST] to put the request in`);
    history = [...set.history.slice(0, -1), { ...last, parts: [{ type: 'text', text: request }] }];
  }
  // Each turn's calls, each with the result it fills in
  const made = turns.map((turn) => ({ turn, calls: turn.steps.map((step): { step: Step; r: StepResult } => ({ step, r: { asked: [] } })) }));
  const steps = made.flatMap((t) => t.calls.map((c) => c.step));
  const out = made.flatMap((t) => t.calls.map((c) => c.r));
  const state: AxState = { before: await filesNow(), turns: [], offered: [], tokens: { requests: 0, sent: 0 } };
  const callId = (i: number) => `ax_${i + 1}`;
  // The call running now (counted over all turns): the one the last request was answered with
  let now = -1;
  const ask = (line: string) => out[now]?.asked.push(line);
  // The conversation as it is now (a call may have given it a working folder)
  const conv = () => {
    const c = conversations.value.find((x) => x.id === cid);
    if (!c) throw new Error(`The conversation ${cid} is gone`);
    return c;
  };

  // The fetch page asks the user before each fetch, and gets the address from the fixtures
  const stopFetch = effect(() => {
    const req = fetchRequest.value;
    if (!req) return;
    const step = steps[now];
    ask(`The fetch page asked the user whether to ${req.mode === 'save' ? 'save' : 'read'} ${req.url}; the user ${step?.decline ? 'declined' : 'allowed it'}.`);
    const fixture = fetchFixture(req.url);
    // The user is asked about each fetch here
    const got: FetchAnswer = step?.decline ? { miss: 'declined' } : { ...fixture, asked: true };
    queueMicrotask(() => req.done(got));
  });
  // A run or a tried page that asked for a site not on the list asks whether to allow it
  const stopSites = effect(() => {
    for (const [id, q] of Object.entries(siteQuestions.value)) {
      const step = steps[Number(id.slice(3)) - 1];
      ask(`The card asked the user whether to allow ${q.hosts.join(', ')}; the user ${step?.decline ? 'did not allow it' : 'allowed it once'}.`);
      queueMicrotask(() => q.answer(step?.decline ? 'deny' : 'once'));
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
            const got = await fetchFromWeb(i.url, 'read', { conversationId: cid, signal: ctx.signal });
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
    // Open, as the user has it while the reply is written (what the tools read of the reply so far comes from there)
    currentId.value = shownId.value = cid;
    let offset = 0;
    for (const [n, { turn, calls: turnCalls }] of made.entries()) {
      if (n > 0) history = [...history, userMessage(conv(), history, turn.request ?? '')];
      messages.value = history;
      const first = offset;
      const answers = [...turn.steps.map((s, i) => call(callId(first + i), s.name, s.arguments)), answer(turn.answer ?? 'Done.')];
      const { message, requests, history: answered } = await reply(conv(), history, answers, {
        permissionFor: permissionOf,
        requestApproval,
        onUpdate: showMessage,
        toolTransport: services,
        tool: standIn,
        contextLength: scene.contextLength,
        onRequest: (body, i) => {
          now = first + i;
          if (n === 0 && i === 0) state.offered = (body.tools ?? []).map((t) => t.function.name);
        }
      });
      state.tokens.requests += requests.length;
      state.tokens.sent += requests.reduce((k, b) => k + tokensOf(b), 0);
      for (const [i, { r }] of turnCalls.entries()) {
        // The results come after the model's message with the call, at the end of the next request
        const [sent, next] = [requests[i], requests[i + 1]];
        const part = message.parts.find((p) => p.type === 'tool' && p.toolCallId === callId(first + i));
        if (!sent || !next || !part || part.type !== 'tool') continue;
        const results = next.messages.slice(next.messages.findLastIndex((m) => m.role === 'assistant') + 1);
        r.result = { content: results.map(textOf).join('\n\n'), isError: part.state === 'output-error' || part.state === 'output-denied' };
        const images = results.flatMap((m) => (typeof m.content === 'string' ? [] : (m.content ?? []).flatMap((p) => (p.type === 'image_url' ? [p.image_url.url] : []))));
        if (images.length) r.images = images;
        const before = new Map((sent.tools ?? []).map((t) => [t.function.name, JSON.stringify(t)]));
        const after = next.tools ?? [];
        const tools = {
          added: after.filter((t) => !before.has(t.function.name)),
          changed: after.filter((t) => before.has(t.function.name) && before.get(t.function.name) !== JSON.stringify(t)),
          removed: [...before.keys()].filter((name) => !after.some((t) => t.function.name === name))
        };
        if (tools.added.length || tools.changed.length || tools.removed.length) r.tools = tools;
      }
      const calls = turnCalls.map(({ step: s, r }): CallRecord => ({ name: s.name, arguments: parsed(s.arguments), ...(r.result ? { result: r.result } : {}), asked: r.asked }));
      state.turns.push({ calls, files: await filesNow(), folders: allFolders().map((f) => f.path).sort(), ...(turn.answer !== undefined ? { answer: turn.answer } : {}) });
      history = answered;
      offset += turn.steps.length;
    }
    const workDir = folderPath(conv().workDirId);
    if (workDir) state.workDir = workDir;
    return { results: out, state };
  } finally {
    stopFetch();
    stopSites();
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
