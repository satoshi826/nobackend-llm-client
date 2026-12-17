// Tools a performance measurement drives (scripts/perf/run.ts, or by hand in the console with `?perf`), as window.__perf.
// Loaded only in perf mode (src/main.tsx), where the app uses a database of its own: nothing here touches real data.
import * as repo from '../lib/db/repo';
import { createBytes, createFile, makeFolder, newFile, setText, storeBytes } from '../lib/db/files';
import { openPane } from '../state/pane';
import { withTakenPaths } from '../lib/db/catalog';
import { moveFolder as moveStoredFolder } from '../lib/db/paths';
import { db, type Conversation, type MessageRecord } from '../lib/db/schema';
import { conversations, currentId, currentPath, loadConversations, showMessage, touchConversation } from '../state/conversations';
import { beginRun, endRun } from '../state/runs';
import { askUser } from '../state/questions';
import { saveSettings, settings } from '../state/settings';
import { openModelPicker, openSettings } from '../state/ui';
import type { ModelInfo, Part } from '../lib/providers/types';
import type { PerfCounts } from './counter';
import { generateDataKey } from '../lib/crypto/data';
import { currentDataKey, seal, setDataKey } from '../lib/db/sealed';
import { runShell, type ShellEntry } from '../lib/sandbox/shell';
import { contributedTools } from '../state/tool-registry';
import { plainTransport } from '../lib/providers/transport';

declare global {
  interface Window {
    /** What the perf runner and the console call (exposePerfTools) */
    __perf?: object;
  }
}

/** What to generate. The long conversation is the one scenarios open (its id is LONG_CONVERSATION) */
export interface SeedSpec {
  /** Short conversations (a question and an answer each) */
  conversations?: number;
  /** Messages in the long conversation (questions and answers with Markdown, code and tables) */
  longMessages?: number;
  /**
   * The long conversation as real ones are: questions and answers of varied sizes, answers that ran tools or thought
   * first, and a few branches (answers written again, questions edited). Its last message is still the newest one shown
   */
  longMixed?: boolean;
  /** Files, spread over `folders` folders */
  files?: number;
  folders?: number;
  /** Give each file one of the short conversations, in turn, inside that conversation's working folder (the Files tab then lists them by conversation) */
  filesInConversations?: boolean;
  /** Images in the top folder */
  images?: number;
  /** Files that are neither text nor pictures (PDFs, archives, documents of other apps), in the top folder */
  others?: number;
  /** Models of the perf provider, as a long list from an aggregator (prices, context, capabilities, badges) */
  models?: number;
  /** Usage records (one per request), spread over the last year */
  usage?: number;
  /** Skills of the user's own (the model may save many) */
  skills?: number;
  /** Entries of the fetch log, spread over the last week, each with a long address (a search with its words) */
  fetchLog?: number;
  /** A page in site/ (index.html, its stylesheet and its script), whose script draws a table of SITE_ROWS rows */
  site?: boolean;
  /** Answers of the changes conversation (CHANGES_CONVERSATION), each editing the same text file of its working folder */
  changes?: number;
}

export const LONG_CONVERSATION = 'perf-long';
export const CHANGES_CONVERSATION = 'perf-changes';
/** The model the changes conversation's folder holds, to edit in the pane */
export const CHANGES_MODEL = 'perf-model';
/** Rows of the table the seeded site draws */
const SITE_ROWS = 500;
const SITE = {
  'site/index.html': `<!doctype html><html><head><meta charset="utf-8"><title>Report</title><link rel="stylesheet" href="style.css"></head><body><h1>Report</h1><table><tbody id="rows"></tbody></table><script src="app.js"></script></body></html>`,
  'site/style.css': `body { font: 14px system-ui; margin: 2rem } table { border-collapse: collapse } td { border: 1px solid #ccc; padding: 2px 6px }`,
  'site/app.js': `const rows = document.getElementById('rows');\nfor (let i = 0; i < ${SITE_ROWS}; i++) rows.insertAdjacentHTML('beforeend', '<tr><td>' + i + '</td><td>Item ' + i + '</td><td>' + (i * 7) % 100 + '</td></tr>');\ndocument.body.dataset.drawn = 'yes';`
};

/**
 * The provider perf builds add (VITE_CUSTOM_PROVIDERS, set by scripts/perf): needs no key, and points at the mock
 * server, so the chat shows without real keys
 */
export const PERF_PROVIDER = 'perf';

const conversation = (id: string, title: string, at: number, leaf: string | null): Conversation =>
  ({ id, title, createdAt: at, updatedAt: at, currentLeafId: leaf, providerId: PERF_PROVIDER, modelId: 'mock-private-fast', pinned: 0, tags: [] });

const message = (id: string, conversationId: string, parentId: string | null, role: 'user' | 'assistant', text: string, at: number): MessageRecord =>
  ({ id, conversationId, parentId, role, parts: [{ type: 'text', text, state: 'done' }], createdAt: at, status: 'done' });

/** An answer of the usual kind: paragraphs, a list, a code block and a table */
function answer(n: number): string {
  return [
    `## Step ${n}`,
    `This answer explains part ${n} of the work. It has a few sentences of plain text, with **bold**, *italics* and \`inline code\`, so the Markdown renderer does what it does for real answers.`,
    '- First point of the list\n- Second point, a little longer than the first one\n- Third point',
    '```ts\n' + Array.from({ length: 12 }, (_, i) => `const value${i} = compute(${n}, ${i}); // line ${i}`).join('\n') + '\n```',
    '| Name | Value | Note |\n| --- | --- | --- |\n' + Array.from({ length: 5 }, (_, i) => `| item ${i} | ${n * i} | row ${i} |`).join('\n'),
    'A closing paragraph sums it up and points to what comes next.'
  ].join('\n\n');
}

const fileText = (i: number) => `# Notes ${i}\n\n` + Array.from({ length: 20 + (i % 60) }, (_, k) => `Line ${k} of file ${i}: some words that make it look like a real document.`).join('\n');

async function tinyImage(i: number): Promise<Blob> {
  const canvas = new OffscreenCanvas(64, 48);
  const g = canvas.getContext('2d');
  if (!g) throw new Error('No 2D context');
  g.fillStyle = `hsl(${(i * 37) % 360} 60% 50%)`;
  g.fillRect(0, 0, 64, 48);
  return canvas.convertToBlob({ type: 'image/png' });
}

/** A conversation whose answers each edit one line of a text file of its working folder, as edit_file records it */
async function seedChanges(n: number, now: number) {
  const id = CHANGES_CONVERSATION;
  const dir = await makeFolder('changes/');
  const path = 'changes/notes.md';
  let text = fileText(1);
  let f = await createFile(newFile({ id: 'perf-changed', path, origin: { kind: 'made' }, text, by: 'model', conversationId: id }), text);
  await createFile(newFile({ id: 'perf-plan', path: 'changes/plan.md', origin: { kind: 'made' }, text: fileText(2), by: 'model', conversationId: id }), fileText(2));
  // A model to edit in the pane (its code loaded only here)
  const box = await import('../lib/scene/gltf').then((g) => g.makeShape('box'));
  await createBytes({ id: CHANGES_MODEL, path: 'changes/box.glb', mime: 'model/gltf-binary', origin: { kind: 'made' }, by: 'model', conversationId: id }, new Blob([box.slice().buffer], { type: 'model/gltf-binary' }));
  let parent: string | null = null;
  for (let i = 0; i < n; i++) {
    const before = f.current.at;
    const lines = text.split('\n');
    lines[2 + (i % 20)] = `Line ${i % 20}, edited in answer ${i}.`;
    text = lines.join('\n');
    f = await setText(f.id, text, 'model');
    const at = now - (n - i) * 60_000;
    const edit: Part = { type: 'tool', toolCallId: `${id}-t${i}`, name: 'edit_file', argsText: '{}', input: { path: 'notes.md' }, state: 'output-available', uiDetails: { fileId: f.id, name: path, change: { before, after: f.current.at } } };
    await repo.putMessage(message(`${id}-q${i}`, id, parent, 'user', `Change line ${i % 20}.`, at));
    // Every fifth answer, the last among them, shows the file it changed (a link alone on its line: a card), and names
    // another in a sentence (a link)
    const a = message(`${id}-a${i}`, id, `${id}-q${i}`, 'assistant', `Changed line ${i % 20}.${i % 5 === 4 ? ' It follows [the plan](plan.md).\n\n[The notes](notes.md)' : ''}`, at + 1000);
    await repo.putMessage({ ...a, parts: [...a.parts, edit] });
    parent = a.id;
  }
  await repo.putConversation({ ...conversation(id, 'Changes', now, parent), workDirId: dir });
}

/** A model as aggregators list them: varied names, descriptions, dates, prices, context lengths and capabilities */
const model = (i: number): Omit<ModelInfo, 'source'> & { source: 'fetched' } => ({
  providerId: PERF_PROVIDER,
  id: `vendor-${i % 23}/model-${i}`,
  name: `Vendor ${i % 23}: Model ${i} ${['Instruct', 'Chat', 'Coder', 'Vision', 'Mini'][i % 5]}`,
  description:
    i % 6 === 5 ? undefined : `Model ${i} from vendor ${i % 23} is tuned for ${['chat', 'code', 'long documents', 'images', 'agents'][i % 5]}. It follows instructions closely, calls tools and answers in many languages.`,
  releasedAt: i % 8 === 7 ? undefined : Date.UTC(2026, 10, 27) - i * 86_400_000,
  knowledgeCutoff: i % 4 === 0 ? Date.UTC(2025, 5, 30) : undefined,
  contextLength: [8192, 32768, 131072, 1_000_000][i % 4],
  capabilities: { tools: i % 2 === 0, vision: i % 3 === 0, reasoning: i % 4 === 0, webSearch: i % 7 === 0, imageOutput: i % 11 === 0 },
  pricing: { inputPerMTok: (i % 9) * 0.15, outputPerMTok: (i % 9) * 0.6, currency: 'USD', ...(i % 10 === 1 ? { saleEndsAt: Date.UTC(2026, 10, 30, 16) } : {}) },
  privacy: (['private', 'anonymized', 'unknown'] as const)[i % 3],
  tags: i % 13 === 0 ? ['free'] : [],
  source: 'fetched'
});

const sentence = (n: number, k: number) => `Sentence ${k} about part ${n} says a little more, as an answer of a usual length does.`;

/** A question: mostly short, sometimes a paragraph, now and then a pasted text */
function question(n: number): string {
  if (n % 20 === 7) return `Look at this text, part ${n}:\n\n` + Array.from({ length: 30 }, (_, k) => `Pasted line ${k}: some words copied from a document or a log.`).join('\n');
  if (n % 6 === 1) return `About part ${n}: ` + Array.from({ length: 5 }, (_, k) => sentence(n, k)).join(' ') + ' What should I do next?';
  return `Question ${n}: how does part ${n} work?`;
}

/** An answer's parts: a short reply, a usual Markdown answer, a long one with more code, or one that thought and ran tools first */
function answerParts(n: number): Part[] {
  const text = (t: string): Part => ({ type: 'text', text: t, state: 'done' });
  switch (n % 10) {
    case 0:
    case 3:
    case 6:
      return [text(Array.from({ length: 3 }, (_, k) => sentence(n, k)).join(' '))];
    case 1:
    case 4:
    case 8:
      return [text(answer(n))];
    case 7:
      return [text(answer(n) + '\n\n```py\n' + Array.from({ length: 40 }, (_, i) => `result_${i} = transform(data[${i}], step=${n})  # line ${i}`).join('\n') + '\n```\n\n' + Array.from({ length: 6 }, (_, k) => sentence(n, k)).join(' '))];
    default: {
      const tools = Array.from({ length: 1 + (n % 3) }, (_, i): Part => {
        const input = { path: `/user/work/notes-${n}-${i}.md` };
        const output = Array.from({ length: 20 }, (_, k) => `Line ${k} of notes ${n}-${i}: what the file says.`).join('\n');
        return { type: 'tool', toolCallId: `perf-long-tool-${n}-${i}`, name: 'read_file', argsText: JSON.stringify(input), input, state: 'output-available', modelOutput: output, startedAt: 1, endedAt: 2 };
      });
      return [{ type: 'reasoning', text: Array.from({ length: 4 }, (_, k) => sentence(n, k)).join(' '), state: 'done' }, { type: 'step-start' }, ...tools, { type: 'step-start' }, text(answer(n))];
    }
  }
}

/**
 * The messages of a mixed long conversation (SeedSpec.longMixed), oldest first: `n` in all (an even number), the last
 * one the leaf. Every 40th answer was written again twice (three versions), every 100th question was edited (the
 * first version keeps its answer)
 */
function mixedConversation(n: number, now: number): MessageRecord[] {
  const out: MessageRecord[] = [];
  const add = (parentId: string | null, role: 'user' | 'assistant', turn: number): MessageRecord => {
    const i = out.length;
    const m: MessageRecord = {
      ...message(`${LONG_CONVERSATION}-${i}`, LONG_CONVERSATION, parentId, role, '', now - (n - i) * 60_000),
      parts: role === 'user' ? [{ type: 'text', text: question(turn), state: 'done' }] : answerParts(turn),
      ...(role === 'assistant' ? { meta: { providerId: PERF_PROVIDER, model: 'mock-private-fast', usage: { inputTokens: 2000 + turn * 40, outputTokens: 300 + (turn % 700) }, costUsd: 0.001 } } : {})
    };
    out.push(m);
    return m;
  };
  let parent: string | null = null;
  for (let turn = 0; out.length < n; turn++) {
    const left = n - out.length;
    if (turn % 100 === 50 && left >= 4) add(add(parent, 'user', turn).id, 'assistant', turn);
    const q = add(parent, 'user', turn);
    if (turn % 40 === 20 && left >= 4) for (let v = 0; v < 2; v++) add(q.id, 'assistant', turn + v + 1);
    parent = add(q.id, 'assistant', turn).id;
  }
  return out;
}

/** Generate data for measurements (in perf mode's own database). Reload afterwards so the app starts from it */
async function seed(spec: SeedSpec) {
  const now = Date.now();
  // The chat shows only with a provider set up (and the passphrase question answered); one set up before stays
  await saveSettings({ enabledProviders: [...new Set([...settings.peek().enabledProviders, PERF_PROVIDER])], passphrasePrompted: true });
  // Short conversations in one go (thousands of them), encrypted after encrypt() as the app would store them
  const convs: Conversation[] = [];
  const msgs: MessageRecord[] = [];
  for (let c = 0; c < (spec.conversations ?? 0); c++) {
    const id = `perf-c${c}`;
    const at = now - (c + 2) * 3_600_000;
    msgs.push(message(`${id}-q`, id, null, 'user', `Question ${c}`, at), message(`${id}-a`, id, `${id}-q`, 'assistant', answer(c), at + 1000));
    const conv = conversation(id, `Conversation ${c}`, at, `${id}-a`);
    convs.push(spec.filesInConversations && c < (spec.files ?? 0) ? { ...conv, workDirId: await makeFolder(`work-${c}/`) } : conv);
  }
  const key = currentDataKey();
  const msgRows = key ? await Promise.all(msgs.map((m) => seal('messages', m))) : msgs;
  const convRows = key ? await Promise.all(convs.map((c) => seal('conversations', c))) : convs;
  await db().transaction('rw', db().conversations, db().messages, async () => {
    await db().messages.bulkPut(msgRows);
    await db().conversations.bulkPut(convRows);
  });
  const n = spec.longMessages ?? 0;
  if (n && spec.longMixed) {
    const rows = mixedConversation(n, now);
    const sealed = key ? await Promise.all(rows.map((m) => seal('messages', m))) : rows;
    await db().messages.bulkPut(sealed);
    await repo.putConversation(conversation(LONG_CONVERSATION, 'Long conversation', now, rows.at(-1)?.id ?? null));
  } else if (n) {
    let parent: string | null = null;
    for (let i = 0; i < n; i++) {
      const id = `${LONG_CONVERSATION}-${i}`;
      const user = i % 2 === 0;
      await repo.putMessage(message(id, LONG_CONVERSATION, parent, user ? 'user' : 'assistant', user ? `Question ${i}: how does part ${i} work?` : answer(i), now - (n - i) * 60_000));
      parent = id;
    }
    await repo.putConversation(conversation(LONG_CONVERSATION, 'Long conversation', now, parent));
  }
  const folders = Math.max(1, spec.folders ?? 1);
  for (let i = 0; i < (spec.files ?? 0); i++) {
    const text = fileText(i);
    const c = spec.filesInConversations && spec.conversations ? i % spec.conversations : null;
    const path = c === null ? `folder-${i % folders}/notes-${i}.md` : `work-${c}/notes-${i}.md`;
    await createFile(newFile({ id: `perf-f${i}`, path, origin: { kind: 'made' }, text, by: 'model', conversationId: c === null ? undefined : `perf-c${c}` }), text);
  }
  if (spec.changes) await seedChanges(spec.changes, now);
  if (spec.site) for (const [i, [path, text]] of Object.entries(SITE).entries()) await createFile(newFile({ id: `perf-site-${i}`, path, origin: { kind: 'made' }, text, by: 'model' }), text);
  if (spec.usage) {
    const n = spec.usage;
    await db().usage.bulkPut(
      Array.from({ length: n }, (_, i) => ({
        id: `perf-u${i}`,
        at: now - Math.floor((i / n) * 365 * 86_400_000),
        providerId: PERF_PROVIDER,
        model: `vendor-${i % 23}/model-${i % 40}`,
        kind: i % 10 === 0 ? ('summary' as const) : ('chat' as const),
        inputTokens: 1000 + (i % 5000),
        cachedInputTokens: i % 3 === 0 ? 500 : 0,
        outputTokens: 200 + (i % 900),
        reasoningTokens: 0,
        costUsd: 0.0005 * (1 + (i % 20)),
        costEstimated: i % 4 === 0 || undefined,
        conversationId: spec.conversations ? `perf-c${i % spec.conversations}` : undefined
      }))
    );
  }
  if (spec.fetchLog) {
    const n = spec.fetchLog;
    await db().fetchLog.bulkPut(
      Array.from({ length: n }, (_, i) => ({
        id: `perf-l${i}`,
        at: now - Math.floor((i / n) * 7 * 86_400_000),
        url: `https://search.example/results?q=${encodeURIComponent(`検索 ${i} `.repeat(12))}`,
        kind: (['read', 'save', 'page'] as const)[i % 3],
        conversationId: spec.conversations ? `perf-c${i % spec.conversations}` : undefined,
        outcome: i % 5 === 0 ? { kind: 'declined' as const } : { kind: 'fetched' as const, asked: i % 2 === 0, finalUrl: `https://search.example/r/${i}`, bytes: 20_000 + i }
      }))
    );
  }
  if (spec.skills)
    await db().skills.bulkPut(
      Array.from({ length: spec.skills }, (_, i) => ({
        id: `perf-s${i}`,
        name: `skill-${String(i).padStart(3, '0')}`,
        description: `Does task ${i}: a sentence that says when to use it, as skill descriptions do.`,
        body: `# Skill ${i}\n\nSteps for task ${i}.`,
        modelInvocable: true,
        createdAt: now - i * 60_000,
        updatedAt: now - i * 60_000
      }))
    );
  if (spec.models) await repo.replaceModels(PERF_PROVIDER, Array.from({ length: spec.models }, (_, i) => model(i)));
  for (let i = 0; i < (spec.images ?? 0); i++) await storeBytes({ id: `perf-i${i}`, mime: 'image/png', origin: { kind: 'upload' }, name: `image-${i}.png` }, await tinyImage(i), false);
  const others: [string, string][] = [
    ['pdf', 'application/pdf'],
    ['zip', 'application/zip'],
    ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']
  ];
  for (let i = 0; i < (spec.others ?? 0); i++) {
    const other = others[i % others.length];
    if (!other) break;
    const [ext, mime] = other;
    await storeBytes({ id: `perf-o${i}`, mime, origin: { kind: 'upload' }, name: `other-${i}.${ext}` }, new Blob([`bytes of file ${i}`], { type: mime }), false);
  }
  // The sidebar lists what was seeded without a reload (a data key set by encrypt() lives only in this page)
  await loadConversations();
}

/**
 * Encrypt what is stored from now on, with a fresh data key held in this page only (as after unlocking with a
 * passphrase). Gone on reload: measure in the same page
 */
async function encrypt() {
  setDataKey(await generateDataKey());
  repo.clearSearchCache();
}

/** The full-text search of the sidebar; resolves with the number of conversations found */
async function search(query: string): Promise<number> {
  return (await repo.searchMessages(query)).length;
}

/** The model picker, as the button by the input box opens it */
function openModels() {
  openModelPicker();
}

/** A tab of the settings, as the app opens it */
function settingsTab(tab: string) {
  openSettings(tab);
}

/** A message sent in conversation `id`: it moves to the top of the list, as after a real one */
function touch(id: string) {
  touchConversation(id);
}

/** A file of the seeded site (site/style.css …) written anew by the model, as when it edits the page it made */
async function editSite(path: string, text: string) {
  const i = Object.keys(SITE).indexOf(path);
  if (i < 0) throw new Error(`No ${path} in the site`);
  await setText(`perf-site-${i}`, text, 'model');
}

/** Files saved one after another, as when a model or an upload saves many (each save announces a change) */
async function addFiles(n: number) {
  for (let i = 0; i < n; i++) {
    const text = fileText(i);
    await createFile(newFile({ id: `perf-added-${i}`, path: `added/notes-${i}.md`, origin: { kind: 'made' }, text, by: 'model' }), text);
  }
}

/** A folder moved with everything in it, as renaming it in the Files tab moves it */
async function moveFolder(from: string, to: string) {
  if (!(await withTakenPaths(() => moveStoredFolder(from, to)))) throw new Error(`Could not move ${from} to ${to}`);
}

/** The working folder of shell(): its tree, and its files' bytes by id. Made once for each size, so a line's time is the shell's alone */
const shellFolders = new Map<string, { tree: ShellEntry[]; texts: Map<string, Uint8Array> }>();
function shellFolder(files: number, folders: number) {
  const key = `${files}/${folders}`;
  let got = shellFolders.get(key);
  if (got) return got;
  const enc = new TextEncoder();
  const dir = (path: string): ShellEntry => ({ id: path, path, kind: 'dir', size: 0, mtime: 0, mode: 0o755, owner: 'work' });
  const tree = ['/', '/user', '/user/work', '/tmp', ...Array.from({ length: folders }, (_, f) => `/user/work/folder-${f}`)].map(dir);
  const texts = new Map<string, Uint8Array>();
  for (let i = 0; i < files; i++) {
    const path = `/user/work/folder-${i % folders}/notes-${i}.md`;
    const bytes = enc.encode(fileText(i));
    texts.set(path, bytes);
    tree.push({ id: path, path, kind: 'file', size: bytes.length, mtime: 0, mode: 0o644, owner: 'work' });
  }
  shellFolders.set(key, (got = { tree, texts }));
  return got;
}

/**
 * A command line of the shell run in the sandbox (as a model's would be), on a working folder /user/work of `files`
 * files spread over `folders` folders (folder-0, …), given from memory: what it printed, how many files it read, what
 * it changed and how large that answer was (the changes as JSON, with their contents' bytes)
 */
async function shell(o: { line: string; files: number; folders: number }) {
  const { tree, texts } = shellFolder(o.files, o.folders);
  const job = { line: o.line, cwd: '/user/work', env: { HOME: '/user/work', USER: 'user', PATH: '/bin' }, tty: true, tree, scratch: ['/tmp'], missing: {}, limits: { stdout: 8000, stderr: 2000, buffer: 50 * 1024 * 1024 }, code: 'dry' as const, languages: [], curl: false, sees: false };
  const r = await runShell(job, { read: async (e) => texts.get(e.id) ?? new Uint8Array() });
  const data = r.changes.reduce((n, c) => n + ('data' in c ? c.data.length : 0), 0);
  const json = JSON.stringify(r.changes.map((c) => ('data' in c ? { ...c, data: null } : c))).length;
  return { code: r.code, stdout: r.stdout.slice(0, 2000), stderr: r.stderr.slice(0, 2000), error: r.error, read: r.read.length, changes: r.changes.length, answerBytes: json + data };
}

/**
 * A command line of the bash tool in a conversation, as a model's call runs it: planned (run in the sandbox on what the
 * conversation reaches, the stored files read as the line reads them), then made. Resolves with what the model is
 * given (its start) and whether it failed
 */
async function bash(o: { conversation: string; line: string }) {
  const conv = conversations.peek().find((c) => c.id === o.conversation);
  if (!conv) throw new Error(`No conversation ${o.conversation}`);
  const model: ModelInfo = { providerId: conv.providerId, id: conv.modelId, name: conv.modelId, capabilities: { tools: true }, source: 'manual' };
  const tool = contributedTools({ conv, messageId: '', model, history: [] }).find((t) => t.name === 'bash');
  if (!tool) throw new Error('No bash tool');
  const input = tool.prepare({ command: o.line });
  await tool.plan?.(input);
  const r = await tool.execute(input, { signal: new AbortController().signal, toolCallId: 'perf-bash', transport: plainTransport, authFor: () => undefined });
  return { content: r.content.slice(0, 2000), isError: !!r.isError };
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/** An answer that is one long code block, as when a model writes a whole file */
const codeAnswer = () => 'Here is the file:\n\n```ts\n' + Array.from({ length: 600 }, (_, i) => `  const value${i} = compute(${i}, items[${i}] ?? null); // line ${i}`).join('\n') + '\n```\n\nThat is all.';

/** An answer that is one long table, as when a model compares many things */
const tableAnswer = () =>
  'Here is the comparison:\n\n| Name | Kind | Size | Note |\n| --- | :---: | ---: | --- |\n' +
  Array.from({ length: 200 }, (_, i) => `| item-${i} | **kind ${i % 7}** | ${i * 37} KB | \`note\` for row ${i}, a few words long |`).join('\n') +
  '\n\nThat is all.';

/** An answer that is one long list, as when a model lists many things */
const listAnswer = () =>
  'Here are the steps:\n\n' + Array.from({ length: 150 }, (_, i) => `- **Step ${i}**: run \`task-${i}\` and check that the result of part ${i} is right`).join('\n') + '\n\nThat is all.';

/** A model's long thinking, in paragraphs */
const thinking = () => Array.from({ length: 120 }, (_, n) => Array.from({ length: 3 }, (_, k) => sentence(n, k)).join(' ')).join('\n\n');

/** A tool call the model made and that ran, as an answer shows it above its text */
const toolCall = (i: number): Part => {
  const input = { path: `/user/work/notes-${i}.md` };
  return { type: 'tool', toolCallId: `perf-tool-${i}`, name: 'read_file', argsText: JSON.stringify(input), input, state: 'output-available', modelOutput: `Line 1 of notes ${i}`, startedAt: 1, endedAt: 2 };
};

/**
 * Write the open conversation's last answer again, as if it streamed: `tokens` pieces of text, `perFrame` of them in
 * each frame, through the same updates a real answer uses (code: the answer is one long code block; table: one long
 * table; list: one long list; tools: tool calls that ran before the text; call: the answer is a shell line that writes a
 * long file, its arguments written as a model writes them; reasoning: a long thinking written before a short text).
 * Resolves when it is done
 */
async function stream(o: { tokens: number; perFrame?: number; code?: boolean; table?: boolean; list?: boolean; tools?: number; call?: boolean; reasoning?: boolean }) {
  const conv = currentId.value;
  const last = currentPath.value.at(-1);
  if (!conv || !last || last.role !== 'assistant') throw new Error('Open a conversation that ends with an answer');
  const words = (o.code || o.call ? codeAnswer() : o.table ? tableAnswer() : o.list ? listAnswer() : o.reasoning ? thinking() : answer(7)).split(/(\s+)/);
  const per = o.perFrame ?? 3;
  const tools = Array.from({ length: o.tools ?? 0 }, (_, i) => toolCall(i));
  let text = '';
  const parts = (state: 'streaming' | 'done'): Part[] => {
    if (o.reasoning) return [{ type: 'reasoning', text, state }, ...(state === 'done' ? [{ type: 'text', text: 'Done.', state } as const] : [])];
    if (!o.call) return [...tools, { type: 'text', text, state }];
    const input = { command: `cat > app.ts <<'EOF'\n${text}\nEOF` };
    const argsText = JSON.stringify(input);
    return [...tools, state === 'done' ? { type: 'tool', toolCallId: 'perf-call', name: 'bash', argsText, input, state: 'output-available', modelOutput: '', startedAt: 1, endedAt: 2 } : { type: 'tool', toolCallId: 'perf-call', name: 'bash', argsText: argsText.slice(0, -6), state: 'input-streaming' }];
  };
  beginRun(conv);
  try {
    for (let i = 0; i < o.tokens; i++) {
      text += words[i % words.length];
      if ((i + 1) % per === 0) {
        showMessage({ ...last, status: 'streaming', parts: parts('streaming') });
        await nextFrame();
      }
    }
    showMessage({ ...last, status: 'done', parts: parts('done') });
    await nextFrame();
  } finally {
    endRun(conv);
  }
}

/**
 * A model's questions (ask_user) on the open conversation's last answer, waiting for the user as a running call does:
 * four questions of four options each; the answers, once sent
 */
async function ask() {
  const conv = currentId.value;
  const last = currentPath.value.at(-1);
  if (!conv || !last || last.role !== 'assistant') throw new Error('Open a conversation that ends with an answer');
  const questions = Array.from({ length: 4 }, (_, q) => ({ question: `Question ${q}: which way should part ${q} go?`, files: [], options: Array.from({ length: 4 }, (_, o) => ({ label: `Option ${o} of part ${q}`, files: [] })) }));
  const input = { questions: questions.map((q) => ({ question: q.question, options: q.options.map((o) => ({ label: o.label })) })) };
  beginRun(conv);
  try {
    showMessage({ ...last, status: 'streaming', parts: [...last.parts, { type: 'tool', toolCallId: 'perf-ask', name: 'ask_user', argsText: JSON.stringify(input), input, state: 'input-available' }] });
    return await askUser(conv, 'perf-ask', questions, new AbortController().signal);
  } finally {
    endRun(conv);
  }
}

/** By hand: `__perf.start()`, do something, `__perf.stop()` prints what was rendered meanwhile */
let mark: { at: number; counts: PerfCounts } | null = null;
const copy = (c: PerfCounts): PerfCounts => ({ ...c, byName: { ...c.byName }, byParent: { ...c.byParent } });
const grown = (now: Record<string, number>, was: Record<string, number>) =>
  Object.entries(now)
    .map(([k, n]) => [k, n - (was[k] ?? 0)] as const)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
function counting(): PerfCounts {
  const c = window.__perfCounts;
  if (!c) throw new Error('Not counting: open the page with ?perf');
  return c;
}
function start() {
  mark = { at: performance.now(), counts: copy(counting()) };
}
function stop() {
  if (!mark) throw new Error('Call __perf.start() first');
  const now = counting();
  const was = mark.counts;
  const byName = grown(now.byName, was.byName);
  const byParent = grown(now.byParent, was.byParent);
  const result = { ms: Math.round(performance.now() - mark.at), renders: now.renders - was.renders, mounts: now.mounts - was.mounts, unmounts: now.unmounts - was.unmounts, commits: now.commits - was.commits };
  console.table(result);
  console.table(Object.fromEntries(byName.slice(0, 25)));
  mark = null;
  return { ...result, byName: Object.fromEntries(byName), byParent: Object.fromEntries(byParent) };
}

export function exposePerfTools() {
  window.__perf = { seed, stream, ask, openPane, touch, addFiles, moveFolder, encrypt, search, shell, bash, editSite, shellFolder: (files: number, folders: number) => void shellFolder(files, folders), openModels, settingsTab, start, stop, LONG_CONVERSATION, PERF_PROVIDER };
}
