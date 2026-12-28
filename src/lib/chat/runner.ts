// Execution loop: repeats "generate → run tools (with approval if needed) → regenerate with the results" up to the step limit (maxSteps).
// A draft that has parts already (an answer stopped at the limit, or cut off in the background) goes on from where it
// stopped (continuable).
import type { AuthRef, ChatParams, ProviderConfig, ProviderEvent, ProviderPreset, Transport } from '../providers/types';
import type { Part } from '../providers/types';
import { getAdapter } from '../providers/registry';
import type { MessageRecord } from '../db/schema';
import { inputBudget } from './context';
import { toDefinition, type Permission, type Tool, type ToolContext } from '../tools/types';
import { loadedTools, stepTools, toolTokens, type Withheld } from '../tools/deferred';
import { plainError } from '../tools/caps';
import { applyEvent, type BlockMap } from './events';
import { buildRequestMessages, resolveMedia, turnMessages, withToolNotes, type MediaCaps } from './request';
import { t } from './messages';
import { inEnglish, TranslatedError } from '../i18n';
import { fieldsOf, messageOf } from '../parse';
import { parseArgs } from '../providers/stream';

export { applyEvent } from './events';
export { buildRequestMessages, turnMessages } from './request';

export interface RunOptions {
  provider: ProviderConfig;
  preset: ProviderPreset;
  /** Key to attach (the key vault attaches it) */
  auth: AuthRef | undefined;
  transport: Transport;
  model: string;
  history: MessageRecord[];
  systemPrompt: string;
  params?: ChatParams;
  providerOptions?: Record<string, Record<string, unknown>>;
  draft: MessageRecord;
  signal: AbortSignal;
  /**
   * Whether the app was in the background since the answer started: a request that broke then was cut off by the
   * device pausing the app, not by the provider, and the answer ends with finishReason 'background'
   */
  wasHidden?(): boolean;
  /** What happened since the model was last told, told with a step's results (turn: the answer so far) */
  notices?(turn: MessageRecord): Promise<Record<string, string>>;
  /**
   * Whether the user's next message waits: once a step's calls have their results, the answer then ends with
   * finishReason 'followed' in place of its next request, and the message follows it
   */
  followed?(): boolean;
  onUpdate(m: MessageRecord): void;
  onEvent?(ev: ProviderEvent): void;
  persist(m: MessageRecord): Promise<void>;
  /** Steps before the answer stops with finishReason 'limit' (with tools; 25 when not given) */
  maxSteps?: number;
  persistIntervalMs?: number;
  /** The model's context length. If known, old messages are dropped so it is not exceeded */
  contextLength?: number;
  maxOutputTokens?: number;
  /** Whether to send earlier reasoning back (user setting) */
  resendReasoning?: boolean;
  /** Prompt cache routing key (conversation ID) */
  cacheKey?: string;
  /** Available tools (empty means no tools, i.e. a single step) */
  tools?: Tool[];
  /**
   * Tools added per step (replacing a tool in tools with the same name).
   * Lets a skill's tools become available from the step right after the skill is loaded
   */
  dynamicTools?(turn: MessageRecord): Tool[];
  /** Tools not offered at this step that the conversation has in another setup: why, told to a call of one */
  withheldTools?(turn: MessageRecord): Withheld;
  toolContext?: Omit<ToolContext, 'signal' | 'toolCallId'>;
  /** For a call, with its prepared input */
  permissionFor?(tool: Tool, input: unknown): Permission;
  requestApproval?(req: ApprovalRequest): Promise<ApprovalDecision>;
  /** Use the provider's own web search for this reply */
  webSearch?: 'auto' | 'on';
  /** Ask for images in the reply (models that output images) */
  imageOutput?: boolean;
  /** What the model takes as itself (images, PDFs): media parts are filled for it, or sent as their text */
  media?: MediaCaps;
  /** Store a generated image from the reply; returns the file part to add (without it, images are dropped) */
  saveImage?(data: string, mimeType: string): Promise<Extract<Part, { type: 'file' }> | null>;
}

/** Tool approval request (the UI asks the user and answers) */
export interface ApprovalRequest {
  toolCallId: string;
  tool: Tool;
  input: unknown;
  /** What the tool's plan says the call will do */
  plan?: unknown;
  signal: AbortSignal;
}
export interface ApprovalDecision {
  approved: boolean;
  /** "Always allow" */
  always?: boolean;
  reason?: string;
  /** The argument the user edited (the tool's editable field) and what they made it */
  edit?: { key: string; value: string };
}

type ToolPart = Extract<Part, { type: 'tool' }>;

/** The call failed. An error of the app's own (TranslatedError) is shown in the UI language and read by the model in English */
function fail(call: ToolPart, e: unknown) {
  call.state = 'output-error';
  call.error = plainError(e instanceof Error ? e.message : String(e));
  call.modelError = e instanceof TranslatedError ? plainError(e.english) : undefined;
}

/** The app denied the call for a reason of its own (shown in the UI language, read by the model in English) */
function deny(call: ToolPart, auto: boolean, reason: () => string) {
  call.state = 'output-denied';
  call.approval = { approved: false, auto, reason: reason() };
  call.modelError = inEnglish(reason);
}

/** The events that carry a piece of what the model writes */
const OUTPUT = new Set<ProviderEvent['type']>(['text-delta', 'reasoning-delta', 'tool-call-start', 'tool-call-delta']);

/** The request broke without an answer of the provider's: the connection dropped, or was aborted by someone but the user */
const brokeOff = (m: MessageRecord): boolean =>
  m.status === 'aborted' || m.error?.kind === 'network-or-cors' || (m.error?.kind === 'server' && m.error.status === undefined);

/**
 * An answer that stopped early, as the draft that goes on with it (null for one that cannot): at the limit of steps, or
 * closed for the user's message (which they then took back), as it is; cut off in the background, without the step it was writing, whose text and calls (none of which ran) are asked
 * for again
 */
export function continuable(m: MessageRecord): MessageRecord | null {
  const { finishReason } = m.meta ?? {};
  if (finishReason === 'limit' || finishReason === 'followed') return structuredClone(m);
  if (finishReason !== 'background') return null;
  const { error: _cut, ...draft } = structuredClone(m);
  return { ...draft, parts: draft.parts.slice(0, Math.max(0, draft.parts.findLastIndex((p) => p.type === 'step-start'))) };
}

export async function runAssistant(o: RunOptions): Promise<MessageRecord> {
  const msg = o.draft;
  msg.status = 'streaming';
  const { finishReason: _ended, ...meta } = msg.meta ?? {};
  msg.meta = { ...meta, providerId: o.provider.id, model: o.model };
  const adapter = getAdapter(o.provider);
  const baseTools = o.tools ?? [];
  const maxSteps = o.maxSteps ?? (baseTools.length || o.dynamicTools ? 25 : 1);
  const interval = o.persistIntervalMs ?? 1500;
  let lastPersist = Date.now();
  // Summed across steps, from what an answer that goes on had already
  const had = msg.meta.usage;
  const total = {
    inputTokens: had?.inputTokens ?? 0,
    outputTokens: had?.outputTokens ?? 0,
    reasoningTokens: had?.reasoningTokens ?? 0,
    cachedInputTokens: had?.cachedInputTokens ?? 0,
    cacheWriteTokens: had?.cacheWriteTokens ?? 0,
    cacheWriteHourTokens: had?.cacheWriteHourTokens ?? 0,
    webSearches: had?.webSearches ?? 0,
    outputMs: had?.outputMs ?? 0,
    cost: msg.meta.costUsd ?? 0,
    hasCost: msg.meta.costUsd !== undefined
  };
  // A provider may pause a long server-side turn (pause_turn); it is continued a few times at most
  let pauses = 0;
  let steps = maxSteps;
  // The same call made three times stops the turn (it is going in circles), one refused for its arguments too; a change
  // made in between starts the count again, since reading or trying the same thing after a change is progress
  const callCounts = new Map<string, number>();
  const repeated = (sig: string) => {
    const n = (callCounts.get(sig) ?? 0) + 1;
    callCounts.set(sig, n);
    return n >= 3;
  };
  const base = buildRequestMessages(o.history, o.systemPrompt, {
    resendReasoning: o.resendReasoning,
    providerId: o.provider.id,
    model: o.model,
    budget: inputBudget(o.contextLength, o.maxOutputTokens),
    tools: toolTokens(baseTools)
  });
  if (base.dropped > 0) msg.meta = { ...msg.meta, truncated: base.dropped };

  const media = o.media ?? { vision: false, pdf: false };
  for (let step = 0; step < steps; step++) {
    const blocks: BlockMap = {};
    const extra = o.dynamicTools?.(msg) ?? [];
    // Deferred tools go as a line in load_tools until the conversation loads them (or calls one)
    const withheld = o.withheldTools?.(msg) ?? {};
    const { sent, callable: tools } = stepTools([...baseTools.filter((t) => !extra.some((x) => x.name === t.name)), ...extra], loadedTools([...o.history, msg]), withheld);
    if (msg.parts.length) msg.parts.push({ type: 'step-start' });
    const segStart = msg.parts.length;
    const req = {
      model: o.model,
      messages: await resolveMedia(withToolNotes([...base.messages, ...turnMessages(msg)]), media),
      params: o.params,
      tools: sent.length ? sent.map(toDefinition) : undefined,
      providerOptions: o.providerOptions,
      cacheKey: o.cacheKey,
      webSearch: o.webSearch,
      imageOutput: o.imageOutput,
      maxOutputTokens: o.maxOutputTokens,
      signal: o.signal
    };
    let sawTerminal = false;
    // When the first and the last piece of the output arrived
    let output: { from: number; to: number } | undefined;
    let failed = false;
    try {
      for await (let ev of adapter.chat(o.provider, o.preset, o.auth, req, o.transport)) {
        if (OUTPUT.has(ev.type)) output = { from: output?.from ?? performance.now(), to: performance.now() };
        if (ev.type === 'usage') {
          total.inputTokens += ev.usage.inputTokens ?? 0;
          total.outputTokens += ev.usage.outputTokens ?? 0;
          total.reasoningTokens += ev.usage.reasoningTokens ?? 0;
          total.cachedInputTokens += ev.usage.cachedInputTokens ?? 0;
          total.cacheWriteTokens += ev.usage.cacheWriteTokens ?? 0;
          total.cacheWriteHourTokens += ev.usage.cacheWriteHourTokens ?? 0;
          total.webSearches += ev.usage.webSearches ?? 0;
          if (output) total.outputMs += Math.round(output.to - output.from);
          if (ev.costUsd !== undefined) {
            total.cost += ev.costUsd;
            total.hasCost = true;
          }
          ev = {
            type: 'usage',
            usage: {
              inputTokens: total.inputTokens,
              outputTokens: total.outputTokens,
              reasoningTokens: total.reasoningTokens || undefined,
              cachedInputTokens: total.cachedInputTokens || undefined,
              cacheWriteTokens: total.cacheWriteTokens || undefined,
              cacheWriteHourTokens: total.cacheWriteHourTokens || undefined,
              webSearches: total.webSearches || undefined,
              outputMs: total.outputMs || undefined
            },
            costUsd: total.hasCost ? total.cost : undefined
          };
        }
        if (ev.type === 'image') {
          const part = await o.saveImage?.(ev.data, ev.mimeType).catch(() => null);
          if (part) msg.parts.push(part);
        }
        applyEvent(msg, ev, blocks);
        o.onEvent?.(ev);
        if (ev.type === 'done') sawTerminal = true;
        if (ev.type === 'error') {
          sawTerminal = true;
          failed = true;
        }
        o.onUpdate(msg);
        if (Date.now() - lastPersist > interval) {
          lastPersist = Date.now();
          await o.persist(msg);
        }
      }
    } catch (e) {
      applyEvent(msg, { type: 'error', error: { kind: o.signal.aborted ? 'aborted' : 'server', message: messageOf(e) } }, blocks);
      sawTerminal = true;
      failed = true;
    }
    if (!sawTerminal) {
      if (o.signal.aborted) {
        applyEvent(msg, { type: 'error', error: { kind: 'aborted', message: t('run.stopped') } }, blocks);
        failed = true;
      } else applyEvent(msg, { type: 'done', reason: 'stop' }, blocks);
    }
    // Finalize parts that were cut off midway
    for (const p of msg.parts) if ((p.type === 'text' || p.type === 'reasoning') && p.state === 'streaming') p.state = 'done';
    if (failed && !o.signal.aborted && o.wasHidden?.() && brokeOff(msg)) {
      msg.status = 'error';
      msg.meta = { ...msg.meta, finishReason: 'background' };
      // Calls of the step being written never ran (one cut short would otherwise read as arguments that did not parse)
      for (const p of msg.parts.slice(segStart)) if (p.type === 'tool') fail(p, new TranslatedError(() => t('run.background')));
    }
    if (failed || o.signal.aborted) break;
    // A paused server-side turn: send it back as is to continue (no tools to run)
    if (msg.meta?.finishReason === 'pause' && pauses < 5) {
      pauses++;
      steps++;
      continue;
    }

    // ---- Running tools ----
    const calls = msg.parts.slice(segStart).filter((p): p is ToolPart => p.type === 'tool');
    if (calls.length === 0 || tools.length === 0) break;
    let stop = false;
    // Calls next to each other that may run at the same time and need no asking do (Tool.parallel); any other call
    // waits for them before it plans, asks or runs, and the calls after it wait for it
    const running: Promise<void>[] = [];
    const settle = () => Promise.all(running.splice(0));
    const execute = async (call: ToolPart, tool: Tool, input: unknown) => {
      call.state = 'input-available';
      call.startedAt = Date.now();
      o.onUpdate(msg);
      try {
        if (!o.toolContext) throw new Error('Tools were given with no toolContext');
        const r = await tool.execute(input, { ...o.toolContext, signal: o.signal, toolCallId: call.toolCallId });
        call.modelOutput = r.content;
        if (r.media?.length) {
          call.modelMedia = r.media;
          // Made (and kept) now, not with the next request: the next call may write over the file, or delete it
          await resolveMedia([{ id: msg.id, role: 'assistant', parts: [call] }], media);
        }
        call.uiDetails = r.details;
        call.state = r.isError ? 'output-error' : 'output-available';
        if (r.isError) call.error = call.modelOutput = plainError(r.content);
        else if (tool.risk === 'write') callCounts.clear();
        for (const s of r.sources ?? []) {
          if (!msg.parts.some((p) => p.type === 'source' && p.url === s.url)) msg.parts.push({ type: 'source', url: s.url, title: s.title, snippet: s.snippet });
        }
      } catch (e) {
        // Only the user stops a run (the stop button, deleting the chat): whatever the tool threw then, the model reads that
        fail(call, o.signal.aborted ? new TranslatedError(() => t('run.toolStopped')) : e);
      }
      call.endedAt = Date.now();
      o.onUpdate(msg);
    };
    for (const call of calls) {
      if (o.signal.aborted) break;
      // A call refused for its arguments goes back to the model with why, unless the model keeps making it
      const refused = (e?: unknown) => {
        if (repeated(call.name + call.argsText)) {
          fail(call, new TranslatedError(() => t('run.repeated')));
          stop = true;
        } else if (e !== undefined) fail(call, e);
      };
      if (call.state === 'output-error') {
        refused(); // arguments that did not parse
        continue;
      }
      const tool = tools.find((t) => t.name === call.name);
      if (!tool) {
        const why = Object.hasOwn(withheld, call.name) ? withheld[call.name] : undefined;
        fail(call, new TranslatedError(() => why ?? t('run.unknownTool', { name: call.name })));
        continue;
      }
      let input: unknown;
      try {
        input = tool.prepare(call.input);
      } catch (e) {
        refused(e);
        continue;
      }
      call.input = input;
      if (repeated(call.name + JSON.stringify(input))) {
        fail(call, new TranslatedError(() => t('run.repeated')));
        stop = true;
        continue;
      }
      let perm = o.permissionFor?.(tool, input) ?? 'ask';
      if (perm === 'deny') {
        deny(call, true, () => t('run.forbidden'));
        continue;
      }
      if (tool.parallel && perm === 'allow') {
        call.approval = { approved: true, auto: true };
        running.push(execute(call, tool, input));
        continue;
      }
      await settle();
      if (o.signal.aborted) break;
      // A tool whose changes are known only from its plan makes it first, and asks when the plan says so
      let plan: unknown;
      let planned = false;
      if (tool.asksAfterPlan) {
        try {
          plan = await tool.plan?.(input, { signal: o.signal, toolCallId: call.toolCallId });
          planned = true;
        } catch (e) {
          fail(call, e);
          continue;
        }
        if (o.signal.aborted) break;
        if (tool.asksAfterPlan(plan)) perm = 'ask';
      }
      if (perm === 'ask') {
        if (!o.requestApproval) {
          deny(call, false, () => t('run.noApprovalUi'));
          continue;
        }
        try {
          if (!planned) plan = await tool.plan?.(input, { signal: o.signal, toolCallId: call.toolCallId });
        } catch (e) {
          fail(call, e);
          continue;
        }
        call.state = 'approval-requested';
        o.onUpdate(msg);
        await o.persist(msg);
        const d = await o.requestApproval({ toolCallId: call.toolCallId, tool, input, plan, signal: o.signal });
        if (o.signal.aborted) break;
        if (!d.approved) {
          call.state = 'output-denied';
          call.approval = { approved: false, auto: false, reason: d.reason };
          const note = tool.deniedNote?.(plan);
          if (note) call.modelError = d.reason ? `${note} ${d.reason}` : note;
          o.onUpdate(msg);
          continue;
        }
        if (d.edit) {
          // The edit is the call's now: the model reads its arguments with it
          const edited = { ...fieldsOf(parseArgs(call.argsText).input), [d.edit.key]: d.edit.value };
          call.argsText = JSON.stringify(edited);
          try {
            input = tool.prepare(edited);
            call.input = input;
          } catch (e) {
            fail(call, e);
            continue;
          }
        }
        call.approval = { approved: true, auto: false };
      } else {
        call.approval = { approved: true, auto: true };
      }
      await execute(call, tool, input);
    }
    await settle();
    if (o.signal.aborted) {
      msg.status = 'aborted';
      break;
    }
    if (stop) break;
    if (o.followed?.()) {
      msg.meta = { ...msg.meta, finishReason: 'followed' };
      break;
    }
    // What happened meanwhile goes with the last result, stored before it is sent: later requests send the same again
    const notes = await o.notices?.(msg);
    const last = calls.at(-1);
    if (last && notes && Object.keys(notes).length) {
      last.notes = notes;
      await o.persist(msg);
    }
    if (step === steps - 1) msg.meta = { ...msg.meta, finishReason: 'limit' };
  }
  if (msg.status === 'streaming') msg.status = 'done';
  // The provider's raw blocks were only needed while the turn ran, but those it keeps for later turns
  msg.parts = msg.parts.filter((p) => p.type !== 'provider-content' || p.kept);
  for (const p of msg.parts) if (p.type === 'server-tool' && p.state === 'running') p.state = msg.error ? 'error' : 'done';
  o.onUpdate(msg);
  await o.persist(msg);
  return msg;
}
