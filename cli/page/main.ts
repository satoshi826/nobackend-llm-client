// The CLI's page: the app's logic with no screen. It follows the app's signals and hands what they say to the CLI in
// Node, which pulls it (`next`) and answers what is asked (`answer`): Node calls window.nbl through the browser's
// debugging pipe, and nothing here can call Node but for the folder's files (file-store.desktop.ts)
import { effect } from '@preact/signals';
import { approvalNote, DELETE_FILES, giveWorkDir, parseShellDetails, RUN_CODE, siteQuestions } from '../../src/features/files/logic';
import { GENERATE_IMAGE, imageCallInWords } from '../../src/features/media/logic';
import { searchNote } from '../../src/features/web/logic';
import '../../src/features/skills/logic';
import '../../src/features/about/logic';
import { ensureCatalog } from '../../src/lib/db/catalog';
import { makeFolder } from '../../src/lib/db/files';
import { placeDatabase } from '../../src/lib/db/place';
import * as repo from '../../src/lib/db/repo';
import { databaseName, setDatabaseName, type Conversation, type MessageRecord } from '../../src/lib/db/schema';
import { formatList, setLang } from '../../src/lib/i18n';
import { loadLanguage } from '../../src/lib/i18n/load';
import { fieldsOf, messageOf, stringOf } from '../../src/lib/parse';
import { LIBRARY_HOSTS } from '../../src/lib/sandbox/client';
import { pendingApprovals, resolveApproval } from '../../src/state/approvals';
import { conversations, loadConversations, newChat, onMessage, updateConversation } from '../../src/state/conversations';
import { loadFeatureSettings } from '../../src/state/feature-settings';
import { sendMessage } from '../../src/state/generation';
import { connectKeys, keyStatus } from '../../src/state/keys';
import { loadFeatureData, loadLaterData } from '../../src/state/lifecycle';
import { enabledProviders, loadModels, modelOf, modelsStates, providers, refreshModels, visibleModels } from '../../src/state/models';
import { pendingQuestions, type Answer } from '../../src/state/questions';
import { runs, stopGeneration, whenIdle } from '../../src/state/runs';
import { removeSite, sandboxSites } from '../../src/state/sandbox-sites';
import { DEFAULT_SETTINGS, loadSettings, saveSettings, settings } from '../../src/state/settings';
import { activeTasks, stopTask } from '../../src/state/tasks';
import { toast } from '../../src/state/toast';
import type { Permission } from '../../src/lib/tools/types';
import { t } from '../messages';
import type { Choice, Event, Line, Opening, Reply } from '../protocol';
import { followFetches } from './fetch';
import { pathHere, planLines, runsUnasked } from './plan';

// ---- What Node pulls ----

let told: Event[] = [];
let wake: (() => void) | undefined;
function tell(e: Event) {
  told.push(e);
  wake?.();
}
const note = (...lines: Line[]) => tell({ type: 'note', lines });

/** What waits for the user's answer, by id */
const asked = new Map<string, (r: Reply) => void>();
function ask(id: string, q: { lines: Line[]; choices: Choice[]; own: string }, done: (r: Reply) => void) {
  asked.set(id, done);
  tell({ type: 'ask', id, ...q });
}
/** The entries a signal's record gets. An id may come again once its entry is gone: some providers number each answer's calls from 0 */
function fresh<T>(of: () => Record<string, T>, f: (id: string, x: T) => void) {
  let had = new Set<string>();
  effect(() => {
    const now = Object.entries(of());
    const before = had;
    had = new Set(now.map(([id]) => id));
    for (const [id, x] of now) if (!before.has(id)) f(id, x);
  });
}

// ---- The conversation ----

let chat: Conversation = newChat.peek();
let folder = '';
/** The conversation as it is now: its record is replaced as it changes */
const chatNow = (): Conversation => [...conversations.value, newChat.value].find((c) => c.id === chat.id) ?? chat;

/** How much of each part of an answer was told: a text's length; for the others, what was told last */
const shown = new Map<string, number | string>();
/** Each call as the model made it, for its question */
const calls = new Map<string, { name: string; input: unknown }>();

/** A call's first words, on one line: the text it was given first, and the path it saves at */
function callLine(name: string, input: unknown): Line {
  const given = fieldsOf(input);
  const first = Object.values(given).find((v) => typeof v === 'string') ?? '';
  const path = stringOf(given.path);
  return { text: `· ${name}  ${first.replace(/\s+/g, ' ').slice(0, 160)}${path && path !== first ? ` → ${path}` : ''}`, as: 'dim' };
}

function follow(m: MessageRecord) {
  if (m.conversationId !== chat.id || m.role !== 'assistant') return;
  m.parts.forEach((p, i) => {
    const key = `${m.id}/${i}`;
    if (p.type === 'text') {
      const from = Number(shown.get(key) ?? 0);
      // Half of a character waits for the other
      const to = p.text.length - (/[\ud800-\udbff]$/.test(p.text) ? 1 : 0);
      if (to <= from) return;
      tell({ type: 'text', text: p.text.slice(from, to) });
      shown.set(key, to);
    } else if (p.type === 'tool' && p.state !== 'input-streaming') {
      if (!shown.has(key)) {
        calls.set(p.toolCallId, { name: p.name, input: p.input });
        note(callLine(p.name, p.input));
      }
      if (shown.get(key) === p.state) return;
      shown.set(key, p.state);
      if (p.state === 'output-denied') note({ text: `  ${p.approval?.reason ?? t('denied')}`, as: 'dim' });
      const changed = p.name === 'bash' ? parseShellDetails(p.uiDetails)?.changed : undefined;
      if (changed) note({ text: `  ${t('changed', { paths: changed.map((x) => pathHere(x, folder)).join(', ') })}`, as: 'error' });
      if (p.state === 'output-error') note({ text: `  ${t('failed', { message: p.error ?? '' })}`, as: 'error' });
    } else if ((p.type === 'file' || p.type === 'source') && !shown.has(key)) {
      shown.set(key, p.type);
      note({ text: p.type === 'file' ? t('made', { path: pathHere(p.path ?? p.name, folder) }) : `  ${p.title ?? ''} ${p.url}`, as: 'dim' });
    }
  });
}

/** What a permission lets go unasked */
const allowedName = (tool: string) => (tool === DELETE_FILES ? t('deletingFiles') : tool === RUN_CODE ? t('runningCode') : tool);

/** What a call that waits will do, and what the app says of it */
async function approvalLines(id: string, plan: unknown): Promise<Line[]> {
  const { name = '', input } = calls.get(id) ?? {};
  if (name === GENERATE_IMAGE) {
    const { rows, note: said } = await imageCallInWords(chatNow(), input);
    return [...rows.map((r) => ({ text: `${r.label}: ${r.value}` })), { text: said }];
  }
  const said = name === 'web_search' ? searchNote({ input }) : approvalNote({ name, toolCallId: id, input });
  return [...(await planLines(plan, input, folder)), ...(said ? [{ text: said }] : [])];
}

function followSignals() {
  onMessage(follow);
  fresh(
    () => pendingApprovals.value,
    (id, p) => {
      if (runsUnasked(p.plan)) return void resolveApproval(id, { approved: true });
      const choices = [
        { key: 'y', label: t('yes') },
        ...(p.canAlwaysAllow ? [{ key: 'a', label: t('always', { what: allowedName(p.toolName) }) }] : []),
        { key: 'n', label: t('no') }
      ];
      const tool = calls.get(id)?.name ?? p.toolName;
      void approvalLines(id, p.plan)
        // What it will do is not known: said, and still the user's to answer
        .catch((e: unknown): Line[] => [{ text: t('failed', { message: messageOf(e) }), as: 'error' }])
        .then((lines) => {
          // Stopped meanwhile
          if (pendingApprovals.peek()[id] !== p) return;
          ask(id, { lines: [...lines, { text: t('asksToRun', { tool }), as: 'strong' }], choices, own: t('reason') }, (r) => {
            const yes = !!r && 'key' in r && r.key !== 'n';
            void resolveApproval(id, yes ? { approved: true, always: r.key === 'a' } : { approved: false, reason: !r ? t('noTerminal') : 'text' in r ? r.text : undefined });
          });
        });
    }
  );
  fresh(
    () => siteQuestions.value,
    (id, q) =>
      ask(
        `${id}/sites`,
        {
          lines: [{ text: t('sites', { hosts: formatList(q.hosts) }), as: 'strong' }],
          choices: [
            { key: 'y', label: t('sitesOnce') },
            { key: 'a', label: t('sitesAlways') },
            { key: 'n', label: t('sitesNo') }
          ],
          own: ''
        },
        (r) => q.answer(!r || !('key' in r) || r.key === 'n' ? 'deny' : r.key === 'a' ? 'always' : 'once')
      )
  );
  fresh(
    () => pendingQuestions.value,
    (id, asks) => {
      const answers: Answer[] = [];
      // One after another; with no terminal, the model reads that none was given
      const next = (): void => {
        const q = asks.questions[answers.length];
        if (!q) return asks.answer(answers);
        ask(
          `${id}/${answers.length}`,
          {
            lines: [{ text: q.question, as: 'strong' }, ...q.files.map((f) => ({ text: `  ${pathHere(f.path, folder)}`, as: 'dim' as const }))],
            choices: q.options.map((o, i) => ({ key: String(i + 1), label: [o.label, ...o.files.map((f) => pathHere(f.path, folder))].join('  ') })),
            own: t('own')
          },
          (r) => {
            answers.push(!r ? { text: t('noTerminal') } : 'key' in r ? { choice: Number(r.key) - 1 } : { text: r.text });
            next();
          }
        );
      };
      next();
    }
  );
  effect(() => {
    const said = toast.value;
    if (said) note({ text: said.text, as: said.kind === 'error' ? 'error' : 'dim' });
  });
  followFetches((open) => {
    fetching = open;
    if (open) tell({ type: 'fetch' });
  });
}
let fetching = false;

const tasksRun = () => activeTasks.value.some((x) => x.conversationId === chat.id);
/** Once nothing of the conversation runs: its answer, and the tasks it started */
async function idle(): Promise<void> {
  await whenIdle(chat.id);
  if (tasksRun()) {
    note({ text: t('waitingTasks'), as: 'dim' });
    await new Promise<void>((resolve) => {
      const stop = effect(() => {
        if (!tasksRun()) queueMicrotask(() => (stop(), resolve()));
      });
    });
    return idle();
  }
  const last = await repo.getMessage(conversations.value.find((c) => c.id === chat.id)?.currentLeafId ?? '');
  if (last?.meta?.finishReason === 'limit') note({ text: t('limit'), as: 'dim' });
  tell({ type: 'idle', ok: last?.role === 'assistant' && last.status === 'done' });
}

// ---- The start ----

/**
 * Tools that change files ask here unless the folder's user said otherwise: the folder holds their own files, with no
 * screen to undo in. Some bash lines go without a question (runsUnasked)
 */
const ASKS = { write_file: 'ask', edit_file: 'ask', bash: 'ask' } as const;

/** The start of the app (src/state/screen/app.ts) without what only its screen needs */
async function start(o: Pick<Opening, 'database' | 'lang'>, provider?: string) {
  setDatabaseName(o.database);
  await placeDatabase(databaseName());
  const known = await repo.getSetting('settings', (v) => v !== undefined);
  const keys = connectKeys();
  await loadSettings();
  await saveSettings({ language: o.lang, replySuggestions: false, ...(known ? {} : { toolPermissions: { ...settings.value.toolPermissions, ...ASKS } }) });
  await keys;
  // Every connection with a key is used, and one that needs none once it was asked for (--model local/…)
  await saveSettings({ enabledProviders: [...new Set([...settings.value.enabledProviders, ...providers.value.filter((p) => keyStatus(p.id).present || p.id === provider).map((p) => p.id)])] });
  await Promise.all([loadFeatureSettings(), loadModels()]);
  // The first start with a connection has no list of its models to begin with
  await Promise.all(enabledProviders.value.filter((p) => !modelsStates.value[p.id]?.fetchedAt).map((p) => refreshModels(p.id)));
}

const nameOf = (m: { providerId: string; modelId: string }) => `${m.providerId}/${m.modelId}`;

/** What to tell the user as the conversation opens, or why it cannot */
async function open(o: Opening): Promise<{ error: string } | { lines: Line[] }> {
  const [, provider, model] = /^([^/]+)\/(.+)$/.exec(o.model ?? '') ?? [];
  folder = o.folder;
  await start(o, provider);
  followSignals();
  if (!enabledProviders.value.length) return { error: t('noKey') };
  await loadConversations();
  await loadFeatureData();
  await loadLaterData();
  const [last] = conversations.value;
  chat = (o.last ? last : undefined) ?? newChat.value;
  if (o.model !== undefined) {
    if (!provider || !modelOf(provider, model)) return { error: t('unknownModel', { model: o.model }) };
    await updateConversation({ providerId: provider, modelId: model }, chat.id);
    await saveSettings({ lastProviderId: provider, lastModelId: model });
  }
  // The folder the CLI runs in is the conversation's working folder, there even while it holds no file
  await ensureCatalog();
  await makeFolder(`${folder}/`);
  chat = chatNow();
  await giveWorkDir(chat, `${folder}/`);
  chat = chatNow();
  if (!chat.modelId) return { error: t('noModel') };
  const which = !o.last ? [] : [last ? t('continuing', { title: last.title }) : t('noLast')];
  return { lines: [...which, t('model', { model: nameOf(chat) })].map((text) => ({ text, as: 'dim' })) };
}

/** What the folder's user let go unasked, each with how to ask again: the tools the app or this folder asks about at first, and the sites added to the sandbox's */
const allowed = (): { name: string; takeBack: () => Promise<unknown> }[] => {
  const atFirst: Record<string, Permission> = { ...DEFAULT_SETTINGS.toolPermissions, ...ASKS };
  const { toolPermissions } = settings.value;
  return [
    ...Object.keys(toolPermissions)
      .filter((tool) => toolPermissions[tool] === 'allow' && atFirst[tool] !== 'allow')
      .map((tool) => ({ name: allowedName(tool), takeBack: () => saveSettings({ toolPermissions: { ...settings.value.toolPermissions, [tool]: 'ask' } }) })),
    ...sandboxSites.value.value.hosts.filter((h) => !LIBRARY_HOSTS.includes(h)).map((h) => ({ name: t('reaching', { host: h }), takeBack: () => removeSite(h) }))
  ];
};

const nbl = {
  open,
  /** What happened since the last call, once there is something */
  async next(): Promise<Event[]> {
    if (!told.length) await new Promise<void>((resolve) => (wake = resolve));
    const events = told;
    told = [];
    return events;
  },
  answer(id: string, r: Reply) {
    asked.get(id)?.(r);
    asked.delete(id);
  },
  /** Sends a message; its answer comes as events, up to 'idle' */
  async send(text: string) {
    if (await sendMessage(chatNow(), { text, attachments: [] })) void idle();
    else tell({ type: 'idle', ok: false });
  },
  stop() {
    asked.clear();
    if (runs.peek().has(chat.id)) stopGeneration(chat.id);
    else for (const x of activeTasks.peek()) void stopTask(x.id);
  },
  /** Whether the fetch page is open */
  fetching: () => fetching,
  async models(o: Pick<Opening, 'database' | 'lang'>): Promise<{ error?: string; models: string[] }> {
    await start(o);
    if (!enabledProviders.value.length) return { error: t('noKey'), models: [] };
    return { models: visibleModels.value.map((m) => nameOf({ providerId: m.providerId, modelId: m.id })) };
  },
  /** What is always allowed in the folder, once its database is open */
  async allowed(o: Pick<Opening, 'database' | 'lang'>): Promise<string[]> {
    await start(o);
    return allowed().map((a) => a.name);
  },
  /** Asks again about one of them; what is left */
  async takeBack(name: string): Promise<string[]> {
    await allowed().find((a) => a.name === name)?.takeBack();
    return allowed().map((a) => a.name);
  },
  async keys(lang: Opening['lang'], provider?: string) {
    await loadLanguage(lang);
    setLang(lang);
    return (await import('./keys')).openKeys(provider);
  },
  keysSet: async () => (await import('./keys')).keysSet()
};

declare global {
  interface Window {
    nbl: typeof nbl;
  }
}
window.nbl = nbl;
