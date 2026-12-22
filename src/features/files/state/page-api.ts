// What a page the user shows from the sandbox may ask the app for, with the setting on (Settings → Running code, for
// developers): its site's files (nbl.files), and the models of the providers in use (nbl.models) and their answers in
// OpenAI's Chat Completions shape (nbl.chat.completions.create). A page a model tries (preview_page) gets a stand-in
// that calls no model (standInApi).
import * as fdb from '../../../lib/db/files';
import { newId } from '../../../lib/db/repo';
import { atPath, ensureCatalog, filesIn, isTemporary, type FileEntry } from '../../../lib/db/catalog';
import { pathKey } from '../../../lib/paths';
import { AGENTS_MD, workRelation } from '../../../lib/model-path';
import { getAdapter, getPreset } from '../../../lib/providers/registry';
import { temperatureMax } from '../../../lib/providers/apis';
import type { ChatRequest, ModelInfo, ProviderConfig } from '../../../lib/providers/types';
import { parseCompletionRequest, replyKind, runCompletion, standInEvents, type CompletionRequest, type KeptAnswer, type StandInReply } from '../../../lib/chat/completions';
import { sleep, type PageApi, type PageModel, type SandboxPage } from '../../../lib/sandbox/client';
import { vaultTransport as transport } from '../../../lib/vault/client';
import { authFor } from '../../../state/keys';
import { accountInUse, defaultModel, modelOf, providerById, visibleModels } from '../../../state/models';
import { providerOptionsFor, recordUsage } from '../../../state/request-helpers';
import { messageOf } from '../../../lib/parse';

/** A page's model calls in a minute at most: a loop in a page must not run up a bill */
const CHAT_PER_MINUTE = 20;
/** How long a call past that waits for its turn at most: one that would wait longer is not sent */
const TURN_WAIT_MS = 60_000;
/** Answers with tool calls whose reasoning the app keeps for when the page sends them back, by call, at most */
const KEPT_CALLS = 100;
const CREATE = 'nbl.chat.completions.create';

/**
 * A path the page names, as a path of its site: relative to the site's top ('/' at the start is the top too), with
 * no empty, '.' or '..' parts. Its localStorage file is left to localStorage
 */
function sitePath(site: string, raw: string): string {
  const parts = raw.replace(/^\/+/, '').split('/');
  if (!raw.trim() || parts.some((p) => !p || p === '.' || p === '..' || p.includes('\\'))) throw new Error(`Not a path in the site: ${raw}`);
  const path = site + parts.join('/');
  if (pathKey(path) === pathKey(`${site}localStorage.json`)) throw new Error('localStorage.json is kept through localStorage.');
  return path;
}

/**
 * nbl.files over a site's files, each path the page names checked as sitePath does. store.write: false when the path
 * is taken by a file that is not text, or a folder
 */
function siteFiles(
  site: string,
  store: { list(): Promise<string[]>; read(path: string): Promise<string | Blob | null>; write(path: string, text: string): Promise<boolean> }
): NonNullable<PageApi['files']> {
  return {
    list: () => store.list(),
    read: async (raw) => store.read(sitePath(site, raw)),
    write: async (raw, text) => {
      const path = sitePath(site, raw);
      // Every chat in its folder is sent with it, and a page is code a model may have written
      if (workRelation(path) === 'agentsMd') throw new Error(`A page cannot write ${AGENTS_MD}: only the user changes it.`);
      if (text.length > fdb.MAX_FILE_CHARS) throw new Error(`Too long for a file (${fdb.MAX_FILE_CHARS} characters at most).`);
      if (!(await store.write(path, text))) throw new Error(`A file that is not text, or a folder, is already at ${raw}.`);
    }
  };
}

/**
 * The model a request asks for (the model of a new chat when it names none), refusing up front, with a TypeError
 * that names them, a parameter the app knows the model does not take as asked
 */
function chosenModel(req: CompletionRequest): { cfg: ProviderConfig; modelId: string } {
  const { providerId, modelId } = req.model ? namedModel(req.model) : defaultModel();
  const cfg = providerById(providerId);
  if (!cfg || !modelId || !accountInUse(cfg.id)) throw new Error('No model is available (none is set up, or the app is locked).');
  const t = req.params.temperature;
  const max = temperatureMax(cfg.kind, modelId);
  if (t !== undefined && (max === undefined || t > max))
    throw new TypeError(`${CREATE}: ${pageModelId(cfg.id, modelId)} ${max === undefined ? 'takes no temperature: leave it out' : `takes a temperature of ${max} at most`}.`);
  return { cfg, modelId };
}

/**
 * Turns for a page's model calls, at most `perMinute` sent in any minute: take() ends when its call may be sent (at
 * once, or when the oldest of the last perMinute calls is a minute old), in the order the calls came. A call that would
 * wait more than `maxWaitMs` throws at once, saying so; one stopped while it waits throws an AbortError and gives its
 * turn back
 */
export function callTurns(perMinute: number, maxWaitMs: number): { take(signal: AbortSignal): Promise<void> } {
  /** When each call of the last minute was sent, or will be, in order */
  const sends: number[] = [];
  return {
    async take(signal) {
      const now = Date.now();
      while (sends[0] !== undefined && now - sends[0] >= 60_000) sends.shift();
      const after = sends.at(-perMinute);
      const at = sends.length < perMinute || after === undefined ? now : Math.max(now, after + 60_000);
      if (at - now > maxWaitMs)
        throw new Error(
          `${CREATE}: a page may ask the model ${perMinute} times a minute at most, and this call would wait ${Math.ceil((at - now) / 1000)} s for its turn (more than ${maxWaitMs / 1000} s), so it was not sent.`
        );
      sends.push(at);
      if (at === now) return;
      await sleep(at - now, signal);
      if (signal.aborted) {
        sends.splice(sends.indexOf(at), 1);
        signal.throwIfAborted();
      }
    }
  };
}

/** write: a text file of the site written as its pages do (false: the path is taken by a file that is not text, or a folder) */
export function pageApi(page: FileEntry, site: string, write: (path: string, text: string) => Promise<boolean>): PageApi {
  const turns = callTurns(CHAT_PER_MINUTE, TURN_WAIT_MS);
  const kept = new Map<string, KeptAnswer>();
  return {
    files: siteFiles(site, {
      list: async () => {
        await ensureCatalog();
        return filesIn(site)
          .map((f) => f.path.slice(site.length))
          .sort();
      },
      read: async (path) => {
        await ensureCatalog();
        const file = atPath(path);
        if (!file) return null;
        return file.kind === 'text' ? fdb.readText(file.id) : fdb.readBytes(file.id);
      },
      write
    }),
    completions: {
      parse: (params) => parseCompletionRequest(params, (id) => kept.get(id)),
      create: async (req, signal, onChunk) => {
        const { cfg, modelId } = chosenModel(req);
        await turns.take(signal);
        const now = Date.now();
        const request: ChatRequest = {
          model: modelId,
          messages: req.messages,
          params: req.params,
          tools: req.tools,
          toolChoice: req.toolChoice,
          responseFormat: req.responseFormat,
          providerOptions: providerOptionsFor(cfg.id, 'summary'),
          maxOutputTokens: modelOf(cfg.id, modelId)?.maxOutputTokens,
          signal
        };
        const run = await runCompletion(
          getAdapter(cfg).chat(cfg, getPreset(cfg.id), authFor(cfg.id), request, transport),
          {
            id: `chatcmpl-${newId()}`,
            created: Math.floor(now / 1000),
            model: pageModelId(cfg.id, modelId),
            responseFormat: req.responseFormat,
            ...(req.stream ? { onChunk, usage: req.streamUsage } : {})
          },
          (usage, costUsd) => recordUsage({ id: newId(), conversationId: page.conversationId, providerId: cfg.id, model: modelId, kind: 'chat', usage, costUsd, temporary: isTemporary(page.id) })
        );
        if (run.kept) {
          for (const call of run.completion.choices[0]?.message.tool_calls ?? []) kept.set(call.id, run.kept);
          // The oldest go first: a page sends back its latest answers
          for (const id of [...kept.keys()].slice(0, Math.max(0, kept.size - KEPT_CALLS))) kept.delete(id);
        }
        return req.stream ? undefined : run.completion;
      }
    },
    models: async () => pageModelList()
  };
}

/**
 * The stand-in of a tried page (preview_page), with the setting on: nbl.files over the site's files as the preview
 * serves them (`served`, with the page's own `html`; what it writes is kept for the preview only, as its
 * localStorage is), nbl.models() as a shown page gets it, and create checking the request as for a shown page and
 * answering with `replies`, with no model called: each call takes the first reply not taken that is for what it asks
 * (replyKind), else the first one not taken that names nothing. calls: a line for each call that changed a file or
 * asked for an answer, for the tool's result; unused(): a sentence naming the replies no call took, if any
 */
export function standInApi(served: SandboxPage, html: string, replies: StandInReply[]): { api: PageApi; calls: string[]; unused(): string | undefined } {
  const calls: string[] = [];
  const files = new Map<string, { path: string; data: string | Blob }>();
  for (const [path, data] of [...Object.entries(served.files), [served.path, html] as const]) files.set(pathKey(path), { path, data });
  /** create's calls (refused ones too), and the replies taken */
  let asked = 0;
  const taken = new Set<number>();
  const free = (i: number) => !taken.has(i);
  const replyFor = (kind: string) => {
    const i = replies.findIndex((r, i) => free(i) && r.for === kind);
    return i >= 0 ? i : replies.findIndex((r, i) => free(i) && r.for === undefined);
  };
  return {
    calls,
    unused() {
      const left = replies.flatMap((r, i) => (free(i) ? [`nbl_replies[${i}]${r.for === undefined ? '' : ` (for ${JSON.stringify(r.for)})`}`] : []));
      if (!left.length) return undefined;
      if (!asked) return 'The page made no nbl.chat.completions.create call, so nbl_replies went unused.';
      return `No call took ${left.length === 1 ? left[0] : `${left.slice(0, -1).join(', ')} and ${left.at(-1)}`}.`;
    },
    api: {
      files: siteFiles('', {
        list: async () => [...files.values()].map((f) => f.path).sort(),
        read: async (path) => files.get(pathKey(path))?.data ?? null,
        write: async (path, text) => {
          if (files.get(pathKey(path))?.data instanceof Blob) return false;
          files.set(pathKey(path), { path, data: text });
          calls.push(`files.write ${path} (${text.length} characters, kept for this preview only)`);
          return true;
        }
      }),
      completions: {
        parse: (params) => {
          try {
            return parseCompletionRequest(params);
          } catch (e) {
            calls.push(`chat.completions.create ${++asked}: ${messageOf(e)}`);
            throw e;
          }
        },
        create: async (req, _signal, onChunk) => {
          const n = ++asked;
          const said = (what: string) => calls.push(`chat.completions.create ${n} (${sentOf(req)}): ${what}`);
          let model: string;
          try {
            const { cfg, modelId } = chosenModel(req);
            model = pageModelId(cfg.id, modelId);
          } catch (e) {
            said(messageOf(e));
            throw e;
          }
          const kind = replyKind(req.responseFormat);
          const at = replyFor(kind);
          const reply = replies[at];
          if (!reply) {
            const none = `no unused reply in nbl_replies is for ${JSON.stringify(kind)} or for any call (${replies.length} given)`;
            said(`${none}, so it threw${replies.length ? '' : '. To try the page with answers, pass nbl_replies: the skill page-api says how to write them'}`);
            throw new Error(`preview_page: ${none}.`);
          }
          taken.add(at);
          said('error' in reply ? `threw nbl_replies[${at}] (${reply.error.code})` : `answered with nbl_replies[${at}]${req.stream ? ', streamed' : ''}`);
          const run = await runCompletion(standInEvents(reply), {
            id: `chatcmpl-preview-${n}`,
            created: Math.floor(Date.now() / 1000),
            model,
            responseFormat: req.responseFormat,
            ...(req.stream ? { onChunk, usage: req.streamUsage } : {})
          });
          return req.stream ? undefined : run.completion;
        }
      },
      models: async () => pageModelList()
    }
  };
}

/** What a page sent to create, in short: the model it named, its messages, and the other parameters it gave */
function sentOf(req: CompletionRequest): string {
  const p = req.params;
  return [
    ...(req.model ? [req.model] : []),
    `${req.messages.length} message${req.messages.length === 1 ? '' : 's'}`,
    ...(p.temperature !== undefined ? [`temperature ${p.temperature}`] : []),
    ...(p.maxTokens !== undefined ? [`max_tokens ${p.maxTokens}`] : []),
    ...(req.tools ? [`tools ${req.tools.map((t) => t.name).join(', ')}`] : []),
    ...(req.toolChoice ? [`tool_choice ${typeof req.toolChoice === 'string' ? req.toolChoice : req.toolChoice.name}`] : []),
    ...(req.responseFormat ? [req.responseFormat.type === 'json' ? 'response_format json_object' : `response_format json_schema ${JSON.stringify(req.responseFormat.name)}`] : []),
    ...(req.stream ? ['stream'] : [])
  ].join(', ');
}

/** A model as a page names it: its provider's id, a slash, then the model's own id (which may hold slashes itself) */
const pageModelId = (providerId: string, modelId: string) => `${providerId}/${modelId}`;

/** The models a page may name: those of the providers in use, as their lists were loaded */
const pageModels = () => visibleModels.value.filter((m) => accountInUse(m.providerId)).map((m) => ({ id: pageModelId(m.providerId, m.id), model: m }));

/** The model a page named (a TypeError when it is not one of nbl.models()) */
function namedModel(id: string): { providerId: string; modelId: string } {
  const m = pageModels().find((x) => x.id === id)?.model;
  if (!m) throw new TypeError(`${CREATE}: model ${JSON.stringify(id)} is not one of nbl.models() (ids are "<provider>/<model>").`);
  return { providerId: m.providerId, modelId: m.id };
}

/** nbl.models(): what the app's lists say of each model (what they do not say is left out), the model of a new chat marked default */
function pageModelList(): PageModel[] {
  const first = defaultModel();
  return pageModels().map(({ id, model: m }) => ({
    id,
    name: m.name,
    ...(m.contextLength ? { context_length: m.contextLength } : {}),
    ...pricingOf(m),
    capabilities: capabilitiesOf(m),
    ...(m.providerId === first.providerId && m.id === first.modelId ? { default: true as const } : {})
  }));
}

const pricingOf = (m: ModelInfo) => {
  const p = m.pricing;
  return p && (p.inputPerMTok !== undefined || p.outputPerMTok !== undefined) ? { pricing: { input: p.inputPerMTok, output: p.outputPerMTok } } : {};
};

const capabilitiesOf = ({ capabilities: c }: ModelInfo): PageModel['capabilities'] => ({
  ...(c.tools !== undefined ? { tools: c.tools } : {}),
  ...(c.jsonSchema !== undefined ? { json_schema: c.jsonSchema } : {}),
  ...(c.reasoning !== undefined ? { reasoning: c.reasoning } : {})
});
