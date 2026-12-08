// What a page the user shows from the sandbox may ask the app for, with the setting on (Settings → Running code, for
// developers): its site's files (nbl.files), and the models of the providers in use (nbl.models) and their answers in
// OpenAI's Chat Completions shape (nbl.chat.completions.create). Pages a model tries (preview_page) get none of it.
import * as fdb from '../../../lib/db/files';
import { newId } from '../../../lib/db/repo';
import type { FileEntry } from '../../../lib/db/catalog';
import { isInside, pathKey } from '../../../lib/paths';
import { AGENTS_MD, workRelation } from '../../../lib/model-path';
import { getAdapter, getPreset } from '../../../lib/providers/registry';
import type { ChatRequest, ModelInfo } from '../../../lib/providers/types';
import { parseCompletionRequest, runCompletion, type KeptAnswer } from '../../../lib/chat/completions';
import type { PageApi } from '../../../lib/sandbox/client';
import { vaultTransport as transport } from '../../../lib/vault/client';
import { authFor } from '../../../state/keys';
import { accountInUse, defaultModel, modelOf, providerById, visibleModels } from '../../../state/models';
import { providerOptionsFor, recordUsage } from '../../../state/request-helpers';

/** A page's model calls in a minute at most: a loop in a page must not run up a bill */
const CHAT_PER_MINUTE = 20;
/** Answers with tool calls whose reasoning the app keeps for when the page sends them back, by call, at most */
const KEPT_CALLS = 100;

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

/** write: a text file of the site written as its pages do (false: the path is taken by a file that is not text, or a folder) */
export function pageApi(page: FileEntry, site: string, write: (path: string, text: string) => Promise<boolean>): PageApi {
  const chats: number[] = [];
  const kept = new Map<string, KeptAnswer>();
  return {
    files: {
      list: async () =>
        (await fdb.listFiles())
          .map((f) => f.path)
          .filter((p) => isInside(p, site))
          .map((p) => p.slice(site.length))
          .sort(),
      read: async (raw) => {
        const key = pathKey(sitePath(site, raw));
        const file = (await fdb.listFiles()).find((f) => pathKey(f.path) === key);
        if (!file) return null;
        return file.kind === 'text' ? fdb.readText(file.id) : fdb.readBytes(file.id);
      },
      write: async (raw, text) => {
        const path = sitePath(site, raw);
        // Every chat in its folder is sent with it, and a page is code a model may have written
        if (workRelation(path) === 'agentsMd') throw new Error(`A page cannot write ${AGENTS_MD}: only the user changes it.`);
        if (text.length > fdb.MAX_FILE_CHARS) throw new Error(`Too long for a file (${fdb.MAX_FILE_CHARS} characters at most).`);
        if (!(await write(path, text))) throw new Error(`A file that is not text, or a folder, is already at ${raw}.`);
      }
    },
    completions: {
      parse: (params) => parseCompletionRequest(params, (id) => kept.get(id)),
      create: async (req, signal, onChunk) => {
        const now = Date.now();
        while (chats.length && now - chats[0] > 60_000) chats.shift();
        if (chats.length >= CHAT_PER_MINUTE) throw new Error(`A page may ask the model ${CHAT_PER_MINUTE} times a minute at most.`);
        chats.push(now);
        const { providerId, modelId } = req.model ? namedModel(req.model) : defaultModel();
        const cfg = providerById(providerId);
        if (!cfg || !modelId || !accountInUse(cfg.id)) throw new Error('No model is available (none is set up, or the app is locked).');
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
          (usage, costUsd) => recordUsage({ id: newId(), conversationId: page.conversationId, providerId: cfg.id, model: modelId, kind: 'chat', usage, costUsd, temporary: fdb.isTemporaryFile(page.id) })
        );
        if (run.kept) {
          for (const call of run.completion.choices[0].message.tool_calls ?? []) kept.set(call.id, run.kept);
          // The oldest go first: a page sends back its latest answers
          for (const id of [...kept.keys()].slice(0, Math.max(0, kept.size - KEPT_CALLS))) kept.delete(id);
        }
        return req.stream ? undefined : run.completion;
      }
    },
    models: async () => pageModels().map(({ id, model: m }) => ({ id, name: m.name, ...(m.contextLength ? { context_length: m.contextLength } : {}), ...pricingOf(m) }))
  };
}

/** A model as a page names it: its provider's id, a slash, then the model's own id (which may hold slashes itself) */
const pageModelId = (providerId: string, modelId: string) => `${providerId}/${modelId}`;

/** The models a page may name: those of the providers in use, as their lists were loaded */
const pageModels = () => visibleModels.value.filter((m) => accountInUse(m.providerId)).map((m) => ({ id: pageModelId(m.providerId, m.id), model: m }));

/** The model a page named (a TypeError when it is not one of nbl.models()) */
function namedModel(id: string): { providerId: string; modelId: string } {
  const m = pageModels().find((x) => x.id === id)?.model;
  if (!m) throw new TypeError(`nbl.chat.completions.create: model ${JSON.stringify(id)} is not one of nbl.models() (ids are "<provider>/<model>").`);
  return { providerId: m.providerId, modelId: m.id };
}

const pricingOf = (m: ModelInfo) => {
  const p = m.pricing;
  return p && (p.inputPerMTok !== undefined || p.outputPerMTok !== undefined) ? { pricing: { input: p.inputPerMTok, output: p.outputPerMTok } } : {};
};
