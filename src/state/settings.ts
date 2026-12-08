import { signal } from '@preact/signals';
import * as repo from '../lib/db/repo';
import { defineFeatureSettings, pickLegacy } from './feature-settings';
import { registerDataLoader } from './lifecycle';
import { detectLang, getLang, setLang, setLanguageTracker, type Lang } from '../lib/i18n';
import type { Permission } from '../lib/tools/types';
import type { SandboxNetwork } from '../lib/sandbox/client';

export type { ModelSort, ModelFilter } from '../lib/model-list';
import type { ModelSort, ModelFilter } from '../lib/model-list';
import type { BackgroundSetting } from './background';

export interface Settings {
  /** Last used model (new chats start with it) */
  lastProviderId: string;
  lastModelId: string;
  /** Sort order and filters of the model list */
  modelSort: ModelSort;
  modelFilters: ModelFilter[];
  theme: 'system' | 'light' | 'dark';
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
  /** The offer to install the app was taken or closed: it is not shown again (Settings → Privacy still offers it) */
  installOffered: boolean;
  /**
   * Connections turned on. A provider is a connection while its key is stored (state/models.ts connections); one that
   * needs no key is a connection while it is here. A connection with a key that is not here is turned off
   */
  enabledProviders: string[];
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
  /** Show reply suggestions after an answer */
  replySuggestions: boolean;
  /** Developer view: show the request bodies sent for each reply (Settings → 情報) */
  developerMode: boolean;
  /** Offer models the tools that tell about this app: about_app and list_models (Settings → 情報; features/about) */
  appInfoTools: boolean;
  /** "Run" on html / svg / js code blocks (they run in the sandbox) */
  codeRunButtons: boolean;
  /** HTML / SVG files open as a page (else as code, and the page runs only when asked) */
  htmlFilePreview: boolean;
  /** What pages and code in the sandbox reach: only the sites on the user's list (state/sandbox-sites.ts), any https address, or nothing (lib/sandbox/client.ts) */
  sandboxNetwork: SandboxNetwork;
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
  language: 'auto',
  providerSettings: {},
  temperature: null,
  maxToolSteps: 25,
  lastBackupAt: null,
  keepDataAskedAt: null,
  installOffered: false,
  enabledProviders: [],
  resendReasoning: true,
  autoCompact: true,
  compactThreshold: 0.7,
  compactModel: '',
  passphrasePrompted: false,
  autoLockMinutes: 0,
  favoriteModels: [],
  smoothScroll: true,
  sidebarWidth: 288,
  replySuggestions: true,
  developerMode: false,
  appInfoTools: false,
  codeRunButtons: true,
  htmlFilePreview: true,
  sandboxNetwork: 'allowlist',
  pageApi: false,
  backupIncludeImages: false,
  suggestionCount: 3,
  suggestionTurns: 2,
  suggestionModel: '',
  toolPermissions: { web_search: 'ask', fetch_url: 'ask', load_skill: 'allow', generate_image: 'ask', run_javascript: 'ask' }
};

export const settings = signal<Settings>(DEFAULT_SETTINGS);

/** How wide the sidebar may be made (px) */
export const SIDEBAR_WIDTH = { min: 220, max: 480 };

/** Stored settings over the defaults (tool permissions merged one by one) */
export function settingsFrom(stored: Partial<Settings>): Settings {
  // Development only (goes before the first release): the default instructions moved to textSettings
  const { defaultSystemPrompt: _moved, ...rest } = stored as Partial<Settings> & { defaultSystemPrompt?: unknown };
  return { ...DEFAULT_SETTINGS, ...rest, toolPermissions: { ...DEFAULT_SETTINGS.toolPermissions, ...rest.toolPermissions } };
}

/**
 * The user's own text among the core settings: the instructions every chat is sent with (state/instructions.ts).
 * Sealed with a passphrase like conversations, so it is read with the data, after unlocking
 */
export const textSettings = defineFeatureSettings('chat', { instructions: '' }, {
  sealed: true,
  // Development only (goes before the first release): it used to be in the core record, in plain text, as the
  // instructions new chats started with
  legacy: (old) => {
    const { defaultSystemPrompt } = pickLegacy(old, { defaultSystemPrompt: '' });
    return defaultSystemPrompt ? { instructions: defaultSystemPrompt } : {};
  }
});
// Development only (goes before the first release): the instructions new chats started with become those of every chat
registerDataLoader(async () => {
  const { defaultSystemPrompt: was, ...rest } = textSettings.value.value as { instructions: string; defaultSystemPrompt?: unknown };
  if (was === undefined) return;
  textSettings.value.value = { ...rest, instructions: rest.instructions || (typeof was === 'string' ? was : '') };
  await textSettings.save({});
});
// Development only (goes before the first release): once moved, drop the plain copy from the core record
registerDataLoader(async () => {
  const stored = await repo.getSetting<Record<string, unknown>>('settings', {});
  if ('defaultSystemPrompt' in stored) await repo.setSetting('settings', settings.value);
});

export async function loadSettings() {
  settings.value = settingsFrom(await repo.getSetting<Partial<Settings>>('settings', {}));
  applyTheme();
  applyLanguage();
}

export async function saveSettings(patch: Partial<Settings>) {
  settings.value = { ...settings.value, ...patch };
  await repo.setSetting('settings', settings.value);
  if ('theme' in patch) applyTheme();
  if ('language' in patch) applyLanguage();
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

export function applyLanguage() {
  const l = settings.value.language === 'auto' ? detectLang() : settings.value.language;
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
