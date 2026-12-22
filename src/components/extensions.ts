// UI extension points. Features (src/features/*) register their pieces here at startup, so the core
// screens (sidebar, composer, header, message list, tool cards, settings, main area) never import feature code.
import type { ComponentType } from 'preact';
import type { Conversation, MessageRecord, TaskRecord } from '../lib/db/schema';
import type { Part } from '../lib/providers/types';
import type { SendExtras } from '../state/generation';
import type { MediaItem } from '../state/media';
import type { IconName } from './ui';

export type ToolPart = Extract<Part, { type: 'tool' }>;

/**
 * UI text a feature registers. Registration runs at module load, and the language can change later,
 * so pass a function (e.g. () => t('tab')) to have it translated at render time.
 */
export type Text = string | (() => string);
/** Resolve a registered text during render */
export const textOf = (x: Text): string => (typeof x === 'function' ? x() : x);

// ---- input box ----
/** A mode that takes over the input box (e.g. image mode: the text becomes an image prompt) */
export interface ComposerMode {
  id: string;
  /** The send button's name and icon ("Generate") */
  sendLabel: string;
  sendIcon: IconName;
  placeholder: string;
  touchPlaceholder: string;
  /** Whether sending can work now (e.g. a model with a key is chosen); the send button waits for it */
  ready: boolean;
  send(text: string, conv: Conversation): void | Promise<void>;
  /** Turn the mode off, back to the chat (e.g. when a file is attached, which only a chat takes) */
  leave(): Promise<void>;
  /** Files dropped or pasted into the input box while the mode is on; false when it takes none of them */
  takeFiles?(files: File[]): boolean;
  /** Inside the box, before the text (where attaching is in a chat) and after it (before the send button) */
  Start?: ComponentType<{ api: ComposerApi }>;
  End?: ComponentType<{ api: ComposerApi }>;
  /** Its options, left of its model (bottom right) */
  Options?: ComponentType;
  /** Where its prompts go, in place of the chat model (bottom right) */
  Model?: ComponentType;
}

/** What a key handler or add-on can do with the input box */
export interface ComposerApi {
  text: string;
  setText(v: string): void;
  focus(): void;
  /** The input box (anchor for popovers such as suggestion lists; components/menu.tsx) */
  box: HTMLElement | null;
}

/** Something added to the input box: a button, content above the text area, extras sent with the message */
export interface ComposerAddon {
  id: string;
  /** Where the button goes: inside the box at the bottom left ('inside', e.g. attach), or in the chip row below the box (default) */
  placement?: 'inside' | 'below';
  /** Still shown while another add-on's mode is active (the mode's own add-on is always shown) */
  alwaysShown?: boolean;
  Button?: ComponentType<{ conv: Conversation }>;
  Above?: ComponentType<{ conv: Conversation; api: ComposerApi }>;
  /** The add-on's mode, when it is active for this conversation */
  mode?(conv: Conversation): ComposerMode | null;
  /** Keys in the text area; return true when handled (the input box then does nothing else) */
  onKeyDown?(e: KeyboardEvent, api: ComposerApi): boolean;
  /** Whether the add-on holds something to send (lets the message be sent without text) */
  hasContent?(conv: Conversation): boolean;
  /** Extras for the user message; called once when sending */
  collect?(conv: Conversation): Promise<SendExtras>;
  /** Files dropped or pasted into the input box */
  onFiles?(files: File[], conv: Conversation): void;
  /** A way in on a new chat's empty screen, for what people would not find by themselves */
  entry?: NewChatEntry;
}

/** A button on a new chat's empty screen that does what the add-on's own control does (turns its mode on, opens its menu) */
export interface NewChatEntry {
  icon: IconName;
  label: Text;
  /** Whether it can be used now (default: whenever the add-on is shown) */
  shown?(conv: Conversation): boolean;
  run(): void;
}

// ---- sidebar, main area, header ----
/** A tab at the top of the sidebar (the conversation list is the built-in first tab) */
export interface SidebarTab {
  id: string;
  label: Text;
  icon: IconName;
  Panel: ComponentType;
  /** Called when the tab is chosen (e.g. show the feature's screen in the main area) */
  onSelect?(): void;
}

/** A screen shown in the main area instead of the chat (e.g. the Files tab) */
export interface MainView {
  kind: string;
  Component: ComponentType;
}

/**
 * Something about the conversation shown in the chat header beside its title (its working folder). On a phone, where
 * there is no room for both, it takes the title's place
 */
export interface ChatHeaderPart {
  id: string;
  /** Whether it shows for this conversation (drawn again as what it reads changes) */
  shown(conv: Conversation): boolean;
  /** Drawn before the title; on a phone, an element of it marked `data-names` takes the title's place */
  Component: ComponentType<{ conv: Conversation }>;
}

// ---- messages and tool cards ----
/** How a tool card shows calls of specific tools */
export interface ToolView {
  names: string[];
  /** Card title, e.g. "ファイルの作成" */
  label?(name: string): string | undefined;
  icon?: IconName;
  /** Short text after the title (default: the raw arguments) */
  summary?(p: ToolPart): string | undefined;
  /** Status text once the tool finished (default: "完了") */
  doneStatus?(p: ToolPart): string | undefined;
  /** Status text while the running call waits for the user (a question it asked on its card); undefined: it does not */
  waitingStatus?(p: ToolPart): string | undefined;
  /** Extra content under the card header (shown in every state; it decides itself) */
  Detail?: ComponentType<{ p: ToolPart; live: boolean; owner?: { conversationId: string; messageId: string } }>;
  /** Approval card: the input field the user may edit before running (e.g. the search query) */
  editableField?: { key: string; label: Text };
  /** Approval card: where the input goes and what it costs */
  approvalNote?(p: ToolPart): string;
  /**
   * Approval card: what the call will do, from the tool's plan (lib/tools/types.ts), shown first; the arguments then
   * open under a disclosure, closed
   */
  Plan?: ComponentType<{ plan: unknown }>;
}

/** How a kind of task (state/tasks.ts) is named: on its card, on the line above the input box and in its list */
export interface TaskView {
  kind: string;
  icon: IconName;
  label(): string;
  /** While it runs, as the line says it */
  doing(): string;
  /** What this one makes, from its row or its card */
  summary(x: TaskRecord | MessageRecord): string;
  /** What stopping it does not undo, for the list */
  stopNote?(x: TaskRecord): string | undefined;
}

/** Content a feature renders inside an assistant message (e.g. generated images) */
export interface AssistantExtra {
  id: string;
  /** Shown under the answer's parts */
  Component?: ComponentType<{ m: MessageRecord }>;
  /**
   * A button in the line under the answer (e.g. the files it changed) that opens what it holds below that line; one
   * opens at a time. It draws nothing when it has nothing to hold
   */
  Tray?: { Button: ComponentType<{ m: MessageRecord; open: boolean; onToggle(): void }>; Content: ComponentType<{ m: MessageRecord }> };
  /** The message is answered by the feature, not a chat model (no "waiting" text, no "regenerate with another model") */
  owns?(m: MessageRecord): boolean;
  /** For a message it owns: what the line under the answer shows after regenerate, in place of a chat model's name, tokens and cost */
  Footer?: ComponentType<{ m: MessageRecord }>;
}

/** Extra content above a user message's text (e.g. attached files, picked skills, an image request) */
export type MessageExtra = ComponentType<{ m: MessageRecord }>;

// ---- settings ----
/** A whole settings tab (placed between the core tabs and "プライバシーとデータ", in registration order) */
export interface SettingsTabDef {
  id: string;
  label: Text;
  icon: IconName;
  Component: ComponentType;
}

// ---- registries ----
export const composerAddons: ComposerAddon[] = [];
export const sidebarTabs: SidebarTab[] = [];
export const mainViews: MainView[] = [];
export const chatHeaderParts: ChatHeaderPart[] = [];
export const toolViews: ToolView[] = [];
export const taskViews: TaskView[] = [];
export const assistantExtras: AssistantExtra[] = [];
export const userMessageExtras: MessageExtra[] = [];
export const settingsTabs: SettingsTabDef[] = [];

const upsert = <T extends { id?: string; kind?: string }>(list: T[], item: T, key: keyof T) => {
  const i = list.findIndex((x) => x[key] === item[key]);
  if (i >= 0) list[i] = item;
  else list.push(item);
};
const once = <T>(list: T[], item: T) => {
  if (!list.includes(item)) list.push(item);
};

export const registerComposerAddon = (a: ComposerAddon) => upsert(composerAddons, a, 'id');
export const registerSidebarTab = (t: SidebarTab) => upsert(sidebarTabs, t, 'id');
export const registerMainView = (v: MainView) => upsert(mainViews, v, 'kind');
export const registerChatHeaderPart = (p: ChatHeaderPart) => upsert(chatHeaderParts, p, 'id');
export const registerToolView = (v: ToolView) => once(toolViews, v);
export const registerTaskView = (v: TaskView) => upsert(taskViews, v, 'kind');
export const registerAssistantExtra = (x: AssistantExtra) => upsert(assistantExtras, x, 'id');
export const registerUserMessageExtra = (c: MessageExtra) => once(userMessageExtras, c);
export const registerSettingsTab = (t: SettingsTabDef) => upsert(settingsTabs, t, 'id');

export const taskViewFor = (kind: string) => taskViews.find((v) => v.kind === kind);
export const toolViewFor = (name: string) => toolViews.find((v) => v.names.includes(name));

/** The active input mode for a conversation, and the add-on that owns it */
export function activeComposerMode(conv: Conversation): { addon: ComposerAddon; mode: ComposerMode } | null {
  for (const addon of composerAddons) {
    const mode = addon.mode?.(conv);
    if (mode) return { addon, mode };
  }
  return null;
}

/** Turn off the conversation's input mode, if one is on */
export async function leaveComposerMode(conv: Conversation): Promise<void> {
  await activeComposerMode(conv)?.mode.leave();
}

/** Add-ons shown in the input box right now */
export function visibleComposerAddons(conv: Conversation): ComposerAddon[] {
  const active = activeComposerMode(conv);
  return active ? composerAddons.filter((a) => a === active.addon || a.alwaysShown) : composerAddons;
}

/** The ways in a new chat's empty screen offers now: those of the add-ons shown in the input box that can be used */
export function newChatEntries(conv: Conversation): (NewChatEntry & { id: string })[] {
  return visibleComposerAddons(conv).flatMap((a) => (a.entry && (a.entry.shown?.(conv) ?? true) ? [{ id: a.id, ...a.entry }] : []));
}

/** Merge the extras of the visible add-ons (arrays are concatenated; what is pointed at is one add-on's) */
export async function collectComposerExtras(conv: Conversation): Promise<SendExtras> {
  const out: SendExtras = {};
  for (const a of visibleComposerAddons(conv)) {
    if (!a.collect) continue;
    const e = await a.collect(conv);
    if (e.attachments?.length) out.attachments = [...(out.attachments ?? []), ...e.attachments];
    if (e.pointed) out.pointed = e.pointed;
    if (e.skills?.length) out.skills = [...(out.skills ?? []), ...e.skills];
  }
  return out;
}

// ---- connections ----
/** Something a feature does with a connection, named on that connection in Settings → 接続とキー */
export interface ConnectionFeature {
  id: string;
  label: Text;
  icon: IconName;
  /** Whether this connection (a provider id) offers it */
  offeredBy(providerId: string): boolean;
}
export const connectionFeatures: ConnectionFeature[] = [];
export const registerConnectionFeature = (f: ConnectionFeature) => upsert(connectionFeatures, f, 'id');

// ---- the preview ----
/**
 * How a stored file shows in the preview (the files feature): its name, where it is and what can be done with it in
 * the preview's bar (PreviewBar), and what it holds below (an image or a video in components/media's MediaViewer)
 */
export const filePreview: { Component: ComponentType<{ id: string }> | null } = { Component: null };
export const registerFilePreview = (c: ComponentType<{ id: string }>) => (filePreview.Component = c);

// ---- files an answer names ----
/**
 * How a link to a path in an answer's text shows (the files feature: the file it names in the conversation's working
 * folder). alone: the link is all of its paragraph, which it then takes the place of (to be shown as a card)
 */
export interface FileLinkProps {
  path: string;
  label: string;
  messageId: string;
  alone: boolean;
}
export const fileLink: { Component: ComponentType<FileLinkProps> | null } = { Component: null };
export const registerFileLink = (c: ComponentType<FileLinkProps>) => (fileLink.Component = c);

// ---- running code ----
/** Where code the user runs runs: in a conversation (its working folder), or in a folder of the Files tab (null: none) */
export type RunPlace = { conv: string } | { folder: string | null };
/** What a code block's JavaScript or Python shows when its Run is pressed (the files feature: the shell's node and python3) */
export const codeOutput: { Component: ComponentType<{ lang: 'js' | 'py'; code: string; place: RunPlace }> | null } = { Component: null };
export const registerCodeOutput = (c: ComponentType<{ lang: 'js' | 'py'; code: string; place: RunPlace }>) => (codeOutput.Component = c);

/** Something a feature makes from an image in the preview (an edit, an upscale, a video); it runs in the image's chat */
export interface MediaAction {
  id: string;
  icon: IconName;
  label: Text;
  /** Whether it is offered for this image now, and what it does and costs (its tooltip); undefined: not offered */
  offer(item: MediaItem): { title: string } | undefined;
  /** It runs on an instruction (an edit): the placeholder of the field that asks for it; run gets the text */
  instruction?: Text;
  run(item: MediaItem, text?: string): void | Promise<void>;
}
export const mediaActions: MediaAction[] = [];
export const registerMediaAction = (a: MediaAction) => upsert(mediaActions, a, 'id');
