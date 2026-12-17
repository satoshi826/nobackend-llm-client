import { signal } from '@preact/signals';
import * as repo from '../lib/db/repo';
import { defineFeatureSettings } from './feature-settings';
import { registerHeldData } from './lifecycle';
import { detectLang, getLang, LANGS, setLang, setLanguageTracker, type Lang } from '../lib/i18n';
import { loadLanguage } from '../lib/i18n/load';
import { PERMISSIONS, type Permission } from '../lib/tools/types';
import { SANDBOX_NETWORKS, type SandboxNetwork } from '../lib/sandbox/client';
import { CODE_LANGUAGES, type CodeLanguage } from '../../sandbox/shell-protocol';
import { booleanOf, fieldsOf, finiteOf, isOneOf, listOf, recordOf, stringOf, stringsOf } from '../lib/parse';

export type { ModelSort, ModelFilter } from '../lib/model-list';
import { FILTER_ORDER, MODEL_SORTS, type ModelSort, type ModelFilter } from '../lib/model-list';
import { backgroundFrom, type BackgroundSetting } from './background-setting';
import { cssFamily } from '../lib/fonts';

export interface Settings {
  /** Last used model (new chats start with it) */
  lastProviderId: string;
  lastModelId: string;
  /** Sort order and filters of the model list */
  modelSort: ModelSort;
  modelFilters: ModelFilter[];
  theme: 'system' | 'light' | 'dark';
  /**
   * The device's font families the conversation's text (messages, the composer) and code are drawn in, before the
   * app's own ('' is the app's: applyFonts)
   */
  bodyFont: string;
  codeFont: string;
  /** Page background (state/background.ts; missing fields take the defaults there) */
  background?: Partial<BackgroundSetting>;
  /** Display language ('auto' follows the browser) */
  language: 'auto' | Lang;
  /** Provider-specific settings (the preset's settings). { [providerId]: { [key]: value } } */
  providerSettings: Record<string, Record<string, boolean>>;
  temperature: number | null;
  /** Steps an answer takes with tools before it stops for the user to go on (lib/chat/runner.ts maxSteps) */
  maxToolSteps: number;
  lastBackupAt: number | null;
  /** When the app last asked the browser to keep its data (state/keep-data.ts) */
  keepDataAskedAt: number | null;
  /**
   * When the note that the data is at risk was last taken or closed: it comes back 5 days later while the data is
   * still at risk (state/keep-data.ts; Settings → Privacy offers the ways to keep it all the time)
   */
  keepNoteAt: number | null;
  /** Whether the app tells the user, by the note and a mark on Settings, that the browser may delete the data */
  dataRiskNotes: boolean;
  /**
   * Connections turned on. A provider is a connection while its key is stored (state/models.ts connections); one that
   * needs no key is a connection while it is here. A connection with a key that is not here is turned off
   */
  enabledProviders: string[];
  /** Addresses the user set for connections on this machine (endpoints.ts loopback), by provider id (state/addresses.ts) */
  addresses: Record<string, string>;
  /** Send earlier answers' reasoning back to models it helps (the provider says which: chat-options.ts sendsReasoningBack) */
  resendReasoning: boolean;
  /** Compact automatically when the input exceeds compactThreshold of the context length (compact.ts compactionDue) */
  autoCompact: boolean;
  compactThreshold: number;
  /** Model used for compaction (summarization). 'providerId|modelId'; empty means the conversation's model */
  compactModel: string;
  /** Whether the passphrase prompt was shown after the first key was saved (set, or postponed) */
  passphrasePrompted: boolean;
  /** Lock after this many minutes of inactivity (0 disables; only when a passphrase is set) */
  autoLockMinutes: number;
  /** The wheel eases scrolling areas toward where it points instead of jumping (components/smooth-scroll.ts) */
  smoothScroll: boolean;
  /** Width of the sidebar on wide screens, in px (SIDEBAR_WIDTH bounds it) */
  sidebarWidth: number;
  /** Width of the pane beside the chat on wide screens, in px (at least PANE_MIN_WIDTH; the chat keeps CHAT_MIN_WIDTH) */
  paneWidth: number;
  /** Show reply suggestions after an answer */
  replySuggestions: boolean;
  /** Notify when something needs the user while the app is not in front (state/attention.ts); the browser's permission too */
  notifications: boolean;
  /** Near-silent audio plays while an answer runs, so a phone's browser does not pause the app (state/keep-alive.ts) */
  keepAnswering: boolean;
  /** Developer view: show the request bodies sent for each reply (Settings → 情報) */
  developerMode: boolean;
  /** Offer models the tools that tell about this app: about_app and list_models (Settings → 情報; features/about) */
  appInfoTools: boolean;
  /** "Run" on html / svg / js / python code blocks and on .js / .py files (they run in the sandbox) */
  codeRunButtons: boolean;
  /**
   * The languages models run code in, while they may run code (Settings → Running code): the commands of the model's
   * shell, node and python3. Run, the user's own, runs both whatever these say. Never both off: turning off the last one
   * on sets the permission to "Don't use" instead (switchLanguage)
   */
  runJavaScript: boolean;
  runPython: boolean;
  /** HTML / SVG files open as a page (else as code, and the page runs only when asked) */
  htmlFilePreview: boolean;
  /** What pages and code in the sandbox reach: only the sites on the user's list (state/sandbox-sites.ts), any https address, or nothing (lib/sandbox/client.ts) */
  sandboxNetwork: SandboxNetwork;
  /**
   * Models may use the web (Settings → Web): web_search and the provider's own search, fetch_url, fetch_file, curl in
   * their shell, and the network of the code they run and the pages they try (modelNetwork). Off, none of these
   */
  modelWeb: boolean;
  /** For developers: a page the user shows from the Files tab gets nbl.files and nbl.chat (features/files/state/page-api.ts) */
  pageApi: boolean;
  /** Include images in JSON backups (large) */
  backupIncludeImages: boolean;
  /** Bookmarked models ('providerId|modelId'), shown together at the top of the model picker */
  favoriteModels: string[];
  /** Number of reply suggestions */
  suggestionCount: number;
  /** Number of recent exchanges sent when generating reply suggestions */
  suggestionTurns: number;
  /** Model used for reply suggestions. 'providerId|modelId'; empty means the conversation's model */
  suggestionModel: string;
  /** Per-tool permission (allow: automatic / ask: confirm every time / deny: forbidden) */
  toolPermissions: Record<string, Permission>;
}

export const DEFAULT_SETTINGS: Settings = {
  lastProviderId: '',
  lastModelId: '',
  modelSort: 'recommended',
  modelFilters: [],
  theme: 'dark',
  bodyFont: '',
  codeFont: '',
  language: 'auto',
  providerSettings: {},
  temperature: null,
  maxToolSteps: 25,
  lastBackupAt: null,
  keepDataAskedAt: null,
  keepNoteAt: null,
  dataRiskNotes: true,
  enabledProviders: [],
  addresses: {},
  resendReasoning: true,
  autoCompact: true,
  compactThreshold: 0.7,
  compactModel: '',
  passphrasePrompted: false,
  autoLockMinutes: 0,
  favoriteModels: [],
  smoothScroll: true,
  sidebarWidth: 288,
  paneWidth: 520,
  replySuggestions: true,
  notifications: false,
  keepAnswering: false,
  developerMode: false,
  appInfoTools: false,
  codeRunButtons: true,
  runJavaScript: true,
  runPython: true,
  htmlFilePreview: true,
  sandboxNetwork: 'allowlist',
  modelWeb: true,
  pageApi: false,
  backupIncludeImages: false,
  suggestionCount: 3,
  suggestionTurns: 2,
  suggestionModel: '',
  toolPermissions: { web_search: 'ask', fetch_url: 'ask', load_skill: 'allow', generate_image: 'ask', run_code: 'ask', delete_files: 'ask' }
};

export const settings = signal<Settings>(DEFAULT_SETTINGS);

/** How wide the sidebar may be made (px) */
export const SIDEBAR_WIDTH = { min: 220, max: 480 };
export const PANE_MIN_WIDTH = 320;
export const CHAT_MIN_WIDTH = 360;

const THEMES = ['system', 'light', 'dark'] as const;

/** The stored settings: each field missing or of another type takes its default (tool permissions one by one) */
export function settingsFrom(stored: unknown): Settings {
  const f = fieldsOf(stored);
  const d = DEFAULT_SETTINGS;
  const str = (v: unknown, fallback: string) => stringOf(v) ?? fallback;
  const num = (v: unknown, fallback: number) => finiteOf(v) ?? fallback;
  const numOrNull = (v: unknown, fallback: number | null) => (v === null ? null : (finiteOf(v) ?? fallback));
  const bool = (v: unknown, fallback: boolean) => booleanOf(v) ?? fallback;
  const background = backgroundFrom(f.background);
  return {
    lastProviderId: str(f.lastProviderId, d.lastProviderId),
    lastModelId: str(f.lastModelId, d.lastModelId),
    modelSort: isOneOf(MODEL_SORTS, f.modelSort) ? f.modelSort : d.modelSort,
    modelFilters: listOf(f.modelFilters).filter((x) => isOneOf(FILTER_ORDER, x)),
    theme: isOneOf(THEMES, f.theme) ? f.theme : d.theme,
    bodyFont: str(f.bodyFont, d.bodyFont).trim(),
    codeFont: str(f.codeFont, d.codeFont).trim(),
    ...(background ? { background } : {}),
    language: f.language === 'auto' || isOneOf(LANGS, f.language) ? f.language : d.language,
    providerSettings: recordOf(f.providerSettings, (x) => recordOf(x, booleanOf)),
    temperature: numOrNull(f.temperature, d.temperature),
    maxToolSteps: num(f.maxToolSteps, d.maxToolSteps),
    lastBackupAt: numOrNull(f.lastBackupAt, d.lastBackupAt),
    keepDataAskedAt: numOrNull(f.keepDataAskedAt, d.keepDataAskedAt),
    keepNoteAt: numOrNull(f.keepNoteAt, d.keepNoteAt),
    dataRiskNotes: bool(f.dataRiskNotes, d.dataRiskNotes),
    enabledProviders: stringsOf(f.enabledProviders),
    addresses: recordOf(f.addresses, stringOf),
    resendReasoning: bool(f.resendReasoning, d.resendReasoning),
    autoCompact: bool(f.autoCompact, d.autoCompact),
    compactThreshold: num(f.compactThreshold, d.compactThreshold),
    compactModel: str(f.compactModel, d.compactModel),
    passphrasePrompted: bool(f.passphrasePrompted, d.passphrasePrompted),
    autoLockMinutes: num(f.autoLockMinutes, d.autoLockMinutes),
    smoothScroll: bool(f.smoothScroll, d.smoothScroll),
    sidebarWidth: num(f.sidebarWidth, d.sidebarWidth),
    paneWidth: num(f.paneWidth, d.paneWidth),
    replySuggestions: bool(f.replySuggestions, d.replySuggestions),
    notifications: bool(f.notifications, d.notifications),
    keepAnswering: bool(f.keepAnswering, d.keepAnswering),
    developerMode: bool(f.developerMode, d.developerMode),
    appInfoTools: bool(f.appInfoTools, d.appInfoTools),
    codeRunButtons: bool(f.codeRunButtons, d.codeRunButtons),
    runJavaScript: bool(f.runJavaScript, d.runJavaScript),
    runPython: bool(f.runPython, d.runPython),
    htmlFilePreview: bool(f.htmlFilePreview, d.htmlFilePreview),
    sandboxNetwork: isOneOf(SANDBOX_NETWORKS, f.sandboxNetwork) ? f.sandboxNetwork : d.sandboxNetwork,
    modelWeb: bool(f.modelWeb, d.modelWeb),
    pageApi: bool(f.pageApi, d.pageApi),
    backupIncludeImages: bool(f.backupIncludeImages, d.backupIncludeImages),
    favoriteModels: stringsOf(f.favoriteModels),
    suggestionCount: num(f.suggestionCount, d.suggestionCount),
    suggestionTurns: num(f.suggestionTurns, d.suggestionTurns),
    suggestionModel: str(f.suggestionModel, d.suggestionModel),
    toolPermissions: { ...d.toolPermissions, ...recordOf(f.toolPermissions, (x) => (isOneOf(PERMISSIONS, x) ? x : undefined)) }
  };
}

/** The languages models may run code in: those switched on, none while they may not run code */
export function codeLanguages(s: Settings): CodeLanguage[] {
  if (s.toolPermissions.run_code === 'deny') return [];
  return CODE_LANGUAGES.filter((l) => (l === 'javascript' ? s.runJavaScript : s.runPython));
}

/**
 * The network of what a model runs (a bash line's code and curl) and of the pages it tries: the sandbox's (Settings →
 * Running code) while models may use the web, else none, said so ('webOff'). A page the user opens and the user's own
 * Run take the sandbox's alone
 */
export const modelNetwork = (s: Settings): SandboxNetwork | 'webOff' => (s.modelWeb ? s.sandboxNetwork : 'webOff');

/**
 * What turning a language on or off in Settings → Running code changes: that switch; or, for the last one on, the
 * permission to "Don't use", with both switches back on for when models may run code again
 */
export function switchLanguage(s: Settings, language: CodeLanguage, on: boolean): Partial<Settings> {
  const key = language === 'javascript' ? 'runJavaScript' : 'runPython';
  const other = language === 'javascript' ? s.runPython : s.runJavaScript;
  if (on || other) return { [key]: on };
  return { runJavaScript: true, runPython: true, toolPermissions: { ...s.toolPermissions, run_code: 'deny' } };
}

/**
 * The user's own text among the core settings: the instructions every chat is sent with (state/instructions.ts).
 * Sealed with a passphrase like conversations, so it is read with the data, after unlocking
 */
export const textSettings = defineFeatureSettings('chat', (v) => ({ instructions: stringOf(fieldsOf(v).instructions) ?? '' }), { sealed: true });

export async function loadSettings() {
  settings.value = await repo.getSetting('settings', settingsFrom);
  applyTheme();
  applyFonts();
  await applyLanguage();
}

registerHeldData(() => repo.setSetting('settings', settings.value));

export async function saveSettings(patch: Partial<Settings>) {
  settings.value = { ...settings.value, ...patch };
  await repo.setSetting('settings', settings.value);
  if ('theme' in patch) applyTheme();
  if ('bodyFont' in patch || 'codeFont' in patch) applyFonts();
  if ('language' in patch) await applyLanguage();
}

/** Value of a provider-specific setting (the preset's default if unset) */
export function providerSettingsOf(providerId: string, defs: { key: string; default: boolean }[] = []): Record<string, boolean> {
  const saved = settings.value.providerSettings[providerId] ?? {};
  return Object.fromEntries(defs.map((d) => [d.key, saved[d.key] ?? d.default]));
}

export async function setProviderSetting(providerId: string, key: string, value: boolean) {
  const all = settings.value.providerSettings;
  await saveSettings({ providerSettings: { ...all, [providerId]: { ...all[providerId], [key]: value } } });
}

/** The language in use; components that render text depend on it through the app root */
export const uiLang = signal<Lang>(getLang());
// Every piece of text read during a render subscribes that component to the language
setLanguageTracker(() => void uiLang.value);

/** Shows the language the settings give, once its text has loaded */
export async function applyLanguage() {
  const wanted = () => (settings.value.language === 'auto' ? detectLang() : settings.value.language);
  const l = wanted();
  await loadLanguage(l);
  // The setting changed meanwhile: show that one
  if (l !== wanted()) return applyLanguage();
  setLang(l);
  uiLang.value = l;
  document.documentElement.lang = l;
}

/** Dark only for now: the light theme is not offered (the stored setting is kept for when it comes back) */
export const DARK_ONLY = true;

export function applyTheme() {
  const t = settings.value.theme;
  const dark = DARK_ONLY || t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
}

/** The chosen families go first in the stacks of the conversation's text and of code (styles.css --font-body, --font-mono) */
export function applyFonts() {
  const root = document.documentElement.style;
  for (const [name, family] of [['--body-font', settings.value.bodyFont], ['--code-font', settings.value.codeFont]] as const) {
    if (family) root.setProperty(name, cssFamily(family));
    else root.removeProperty(name);
  }
}
