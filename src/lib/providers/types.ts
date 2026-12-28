// Type definitions for the provider layer
// This layer does not depend on UI or DB.
import type { Endpoint } from './endpoints';
import type { ChatBody } from './openai-compatible';

export type { AdapterKind } from './endpoints';

/** A provider's connection as the adapters use it (fixed at build time: endpoints.ts). Its preset is the one with its id */
export type ProviderConfig = Pick<Endpoint, 'id' | 'name' | 'kind' | 'baseUrl' | 'headers'>;

export interface ModelCapabilities {
  vision?: boolean;
  tools?: boolean;
  reasoning?: boolean;
  /**
   * How much the model can be asked to think, in the provider's words ('low', 'high'...): ChatParams.reasoningEffort.
   * 'none' is thinking turned off, listed where the model can be told not to think
   */
  reasoningEffort?: string[];
  /** The level of reasoningEffort the model takes when a request names none ('none': it thinks only when asked) */
  defaultEffort?: string;
  webSearch?: boolean;
  jsonSchema?: boolean;
  /** Replies can contain generated images (native image output) */
  imageOutput?: boolean;
}

/** A server on the user's own machine that the app knows by what it answers */
export type LocalServer = 'ollama' | 'lmstudio' | 'llamacpp' | 'vllm';

/** What a server on the user's own machine says of a model; what it does not say is left out */
export interface LocalModel {
  /** None: a server the app does not know */
  server?: LocalServer;
  /** Whether it is in memory: one that is not is loaded by the first request, with a context length known only then */
  loaded?: boolean;
  /** As the server writes them ('8B', 'Q4_K_M') */
  parameters?: string;
  quantization?: string;
  sizeBytes?: number;
}

export interface ModelInfo {
  providerId: string;
  id: string;
  name: string;
  description?: string;
  /** When the provider made the model available (ms) */
  releasedAt?: number;
  /** The last day of the model's training data (ms, midnight UTC) */
  knowledgeCutoff?: number;
  /** The longest input and output together; of a model on the user's machine, the length it is loaded with */
  contextLength?: number;
  maxOutputTokens?: number;
  capabilities: ModelCapabilities;
  pricing?: {
    inputPerMTok?: number;
    outputPerMTok?: number;
    /** Input read from the provider's prompt cache (when the provider prices it apart) */
    cachedInputPerMTok?: number;
    /** Input written to the provider's prompt cache (when the provider prices it apart: Anthropic, 1.25x the input) */
    cacheWritePerMTok?: number;
    /** Input written to be kept for an hour, where that costs more (Anthropic, 2x the input) */
    cacheWriteHourPerMTok?: number;
    currency: 'USD';
    /** Set when the price comes from a price list (lib/providers/prices.ts), not the provider's API: that list's date */
    listedAt?: string;
    /** Set when that list is the one read from models.dev, not the app's own */
    listedBy?: 'models.dev';
    /** Set when this price is time-limited: when it ends and the provider's higher regular price applies (ms) */
    saleEndsAt?: number;
  };
  /**
   * private: its provider keeps no prompts / anonymized: relayed to its vendor / device: it runs on the user's own
   * machine / cloud: a server on the user's machine passes it on to its maker's (Ollama's cloud models)
   */
  privacy?: 'private' | 'anonymized' | 'device' | 'cloud' | 'unknown';
  /** 'default', 'free', ...; 'tools': the server says that it was made to call tools (else a tools capability may be assumed) */
  tags?: string[];
  /** Set for a model of a server on the user's own machine */
  local?: LocalModel;
  /** Its server refused a request for the tools it carried (kept while the list is read again: state/models.ts) */
  refusesTools?: true;
  offline?: boolean;
  deprecated?: { date?: string; replacementId?: string };
  source: 'fetched' | 'manual';
}

export type ToolState =
  | 'input-streaming'
  | 'input-available'
  | 'approval-requested'
  | 'approval-responded'
  | 'output-available'
  | 'output-error'
  | 'output-denied';

/**
 * What a model is shown as itself (an image, a PDF): a stored file by its id (an attached file, or what a tool read),
 * whose `data` (base64) the app fills before a request when the model takes it (a model that sees, a provider that
 * reads PDFs), and which stored messages hold without `data`; or a picture a tool made for its result alone (a page's
 * screenshot), with no file, holding its own `data`. `text` goes in its place to a model that does not take it
 */
export interface MediaPart {
  type: 'media';
  /** The stored file; none for a picture that holds its own data */
  fileId?: string;
  name: string;
  mimeType: string;
  /** A PDF's pages to show as images when it cannot go as a document ('1-5') */
  pages?: string;
  /** The stored file's version to send (the time of its stamp); none: the current one */
  version?: number;
  /** What goes in its place when it cannot be shown */
  text?: string;
  data?: string;
}

/**
 * A provider's seal on a piece of reasoning (Anthropic's thinking signature, OpenAI's encrypted reasoning). The
 * provider wants the reasoning back with it, unchanged; no other provider reads it
 */
export interface ReasoningSignature {
  /** The adapter that made it ('anthropic', 'openai') */
  provider: string;
  value: string;
  /** The provider's id of the reasoning, where it wants that back too (OpenAI's reasoning item) */
  id?: string;
  /** The reasoning came encrypted whole, with no text: value is it (Anthropic's redacted thinking) */
  redacted?: true;
}

export type Part =
  | { type: 'text'; text: string; state?: 'streaming' | 'done' }
  | MediaPart
  /** signature: the provider's seal on it, when the provider gives one; it then goes back to that provider unchanged */
  | { type: 'reasoning'; text: string; state?: 'streaming' | 'done'; signature?: ReasoningSignature }
  /** An image or a video stored in the app (a stored file, by its id) */
  | {
      type: 'file';
      fileId: string;
      name: string;
      mimeType: string;
      width?: number;
      height?: number;
      /** Its path in the conversation's working folder when it was made (/user/…), which models are told from then on; else it goes by its name under /attachments/ */
      path?: string;
    }
  | { type: 'source'; url: string; title?: string; snippet?: string }
  /** A tool the chat provider ran on its own servers (native web search). Shown, never executed by the app */
  | { type: 'server-tool'; id: string; name: string; query?: string; state: 'running' | 'done' | 'error'; resultCount?: number; error?: string }
  /**
   * The provider's own content blocks for one step, exactly as received. Sent back in place of the step's
   * parts while the turn runs (some APIs require it, e.g. Anthropic after pause_turn); removed when the turn ends,
   * unless kept: then kept with the answer and sent back in later turns too, so they send the step as it was sent
   * (Gemini's signed parts). container: the provider's workspace the step's code ran in, which the turn's later
   * requests name (Anthropic)
   */
  | { type: 'provider-content'; provider: string; content: unknown[]; container?: string; kept?: true }
  | {
      type: 'tool';
      toolCallId: string;
      name: string;
      /** The arguments as the model sent them (as the user edited them, when they did): what goes back to the model */
      argsText: string;
      /** The arguments as the app reads them, prepared to run once the call runs: the app's own, never sent back */
      input?: unknown;
      state: ToolState;
      approval?: { approved: boolean; reason?: string; auto: boolean };
      modelOutput?: unknown;
      /** Files the result shows the model as themselves (read_file on an image or a PDF) */
      modelMedia?: MediaPart[];
      uiDetails?: unknown;
      /** Why it failed (output-error), shown on the card in the UI language */
      error?: string;
      /**
       * What the model reads of a failure (output-error) or of an app's reason to deny (output-denied, or its note
       * beside the user's denial and reason: Tool.deniedNote), in English.
       * Absent when the text is not the app's own (a tool's raw error, the user's reason) and in parts stored before
       * it: the model then reads `error` / `approval.reason`
       */
      modelError?: string;
      /** What the app tells the model after the result (as MessageRecord.notes with a user's message), by what tells it */
      notes?: Record<string, string>;
      startedAt?: number;
      endedAt?: number;
    }
  | { type: 'step-start' }
  | { type: 'error'; message: string; code?: string };

export interface Usage {
  inputTokens?: number;
  /** Part of the input that hit the prompt cache */
  cachedInputTokens?: number;
  /** Part of the input written to the prompt cache (some providers bill it above the input price) */
  cacheWriteTokens?: number;
  /** Part of the input written to the prompt cache to be kept for an hour (Anthropic) */
  cacheWriteHourTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  /** Searches the provider ran (native web search) */
  webSearches?: number;
  /** How long the output took to arrive, from its first piece to its last, in each request (measured by the app: lib/chat/runner.ts) */
  outputMs?: number;
  /** The part of the list price charged, when the provider served a cheaper tier (flex: 0.5); the full price when absent */
  priceFactor?: number;
}

export interface ChatMessage {
  id: string;
  role: 'system' | 'user' | 'assistant';
  parts: Part[];
  vendorState?: Record<string, unknown>;
  meta?: { providerId?: string; model?: string; usage?: Usage; costUsd?: number; finishReason?: string; truncated?: number };
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
}

/** Whether the model must call a tool: as it chooses (auto), never, some tool (required), or the one named */
export type ToolChoice = 'auto' | 'none' | 'required' | { name: string };

/** An answer asked for as JSON: one JSON object, or one that matches a JSON Schema (strict: as OpenAI's strict mode) */
export type ResponseFormat = { type: 'json' } | { type: 'json-schema'; name: string; schema: Record<string, unknown>; strict?: boolean };

export interface ChatParams {
  temperature?: number;
  maxTokens?: number;
  /** One of the model's reasoningEffort levels ('none': do not think); none sent: the model's default */
  reasoningEffort?: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  params?: ChatParams;
  tools?: ToolDefinition[];
  /** With tools: whether the model must call one (the provider's default, auto, when absent) */
  toolChoice?: ToolChoice;
  /** The answer as JSON: the provider's structured output where the adapter has it, else an instruction */
  responseFormat?: ResponseFormat;
  providerOptions?: Record<string, Record<string, unknown>>;
  /** Prompt cache routing key (routes requests of the same conversation to the same cache) */
  cacheKey?: string;
  /** Use the provider's own web search ('auto': the model decides). Only set for models the preset says can (nativeWebSearch) */
  webSearch?: 'auto' | 'on';
  /** Ask for images in the reply (models with capabilities.imageOutput) */
  imageOutput?: boolean;
  /** The model's longest answer (its model list's), sent by a provider that must be told a length when params set none */
  maxOutputTokens?: number;
  signal: AbortSignal;
}

export type ProviderEvent =
  | { type: 'start'; responseId?: string }
  | { type: 'text-start' | 'reasoning-start'; index: number }
  | { type: 'text-delta' | 'reasoning-delta'; index: number; delta: string }
  | { type: 'text-end'; index: number }
  /** signature: given only when the block arrived whole */
  | { type: 'reasoning-end'; index: number; signature?: ReasoningSignature }
  | { type: 'tool-call-start'; index: number; toolCallId: string; name: string }
  | { type: 'tool-call-delta'; index: number; argsDelta: string }
  | { type: 'tool-call-end'; index: number; input: unknown; parseError?: string }
  | { type: 'source'; url: string; title?: string; snippet?: string }
  /** A provider-side tool started or changed (same id updates the same part) */
  | { type: 'server-tool'; id: string; name: string; query?: string; state: 'running' | 'done' | 'error'; resultCount?: number; error?: string }
  /** The step's content blocks as the provider sent them (see the provider-content part) */
  | { type: 'provider-content'; provider: string; content: unknown[]; container?: string; kept?: true }
  /** A generated image in the reply (base64) */
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'usage'; usage: Usage; costUsd?: number }
  /** The request was refused for the tools it carried, and answered without them */
  | { type: 'tools-refused' }
  | { type: 'account'; balanceUsd?: number; balanceDiem?: number }
  /** pause: the provider paused a long server-side turn; the runner sends the turn back to continue it */
  | { type: 'done'; reason: 'stop' | 'length' | 'tool-calls' | 'content-filter' | 'pause' }
  | { type: 'error'; error: ProviderError };

/** What went wrong, by what the user can do about it (lib/providers/errors.ts maps each provider's signals to these) */
export type ProviderErrorKind =
  | 'auth'
  | 'insufficient-balance'
  | 'rate-limit'
  | 'model-unavailable'
  | 'context-length'
  | 'content-policy'
  | 'overloaded'
  | 'timeout'
  | 'bad-request'
  | 'server'
  | 'network-or-cors'
  | 'host-mismatch'
  | 'aborted';

export interface ProviderError {
  kind: ProviderErrorKind;
  status?: number;
  /** What happened and what to do, in the UI language */
  message: string;
  retryAfterMs?: number;
  /** The app's own advice on what to check (e.g. what may block the provider's host) */
  hint?: string;
  /** The provider's own words, shown only on request (keys taken out) */
  detail?: string;
  /** The parameter of the request the provider names as the cause (OpenAI-style error.param) */
  param?: string;
}

/**
 * Says which key to attach when sending. The key itself never exists in the app.
 * Keys are held by the key vault (a separate page), which attaches them only for allowed hosts.
 */
export interface AuthRef {
  /** Account ID (an LLM provider preset ID, or tavily) */
  keyId: string;
}

/** Network abstraction. Requests with auth are delegated to the key vault; others are sent as is. */
export interface Transport {
  fetch(url: string, init: RequestInit, auth?: AuthRef): Promise<Response>;
}

/**
 * What the app does with a parameter its provider documents for something the app does (docs/principles.md §4):
 * offered to the user (and how a model's support for it is known), set by the app (the value, and why), or left out (why)
 */
export type ParamUse = { offered: string } | { auto: string } | { out: string };

/**
 * A provider's parameters by their place in its request body ('generationConfig.thinkingConfig.thinkingLevel'), and
 * versions of a server tool left out by their type; an entry covers what lies under it. Checked against what the
 * request builders send (param-check.ts)
 */
export type ParamList = Record<string, ParamUse>;

/** Provider-specific setting (boolean; shown under Settings > Connections and keys) */
export interface ProviderSetting {
  key: string;
  label: string;
  desc?: string;
  default: boolean;
}

export interface RequestOptionsContext {
  purpose: 'chat' | 'summary';
  /** Provider's built-in web search for this request ('off' unless a chat reply uses it) */
  webSearch: 'off' | 'auto' | 'on';
  /** Values of ProviderSetting */
  settings: Record<string, boolean>;
}

/** What a provider does differently (presets/define.ts builds one per connection) */
export interface ProviderPreset {
  id: string;
  label: string;
  /** One-liner shown on the provider picker */
  tagline?: string;
  /** The provider's page where a key is made */
  keyUrl?: string;
  /** The provider's page where credit is added (offered when a request fails for want of it) */
  creditUrl?: string;
  /** The catch of the provider's free tier, for providers that have one (they are listed first on the provider picker) */
  freeTier?: string;
  /**
   * Model ids a new chat starts with until the user chooses one, the first one listed wins (after a model the
   * provider's own list marks as its default, tag 'default'); without a match, the first model of the list
   */
  defaultModels?: string[];
  corsHint?: string;
  /** Why no answer came from this address, where the preset can tell more than corsHint */
  unreached?(address: string): Promise<Pick<ProviderError, 'message' | 'hint'>>;
  /** Fetching the model list needs a key (fetched through the vault); decided by the connection (publicModels) */
  modelsNeedKey: boolean;
  /**
   * Which steps' reasoning (reasoning_content) the API takes back: always: every step's / tool-turns: only steps that
   * call tools / never: none (the API rejects it, or the adapter sends only what the provider signed)
   */
  reasoningResend?: 'always' | 'tool-turns' | 'never';
  /**
   * What the reasoning of earlier answers is to this model (none: nothing, and it is not sent unless the chat asks for
   * it). required: the API refuses a request without it, so it is always sent / helps: the model reads it, or it keeps
   * the start of each request as the turn before sent it (prompt cache), so it is sent unless the user turned it off
   */
  earlierReasoning?(modelId: string): 'required' | 'helps' | undefined;
  /**
   * The provider's own web search (no extra key). supports: whether this model can use it.
   * The request carries ChatRequest.webSearch; requestOptions / transformRequest / the adapter turn it into the provider's shape
   */
  nativeWebSearch?: {
    supports(modelId: string, model?: ModelInfo): boolean;
    /** Where queries go and what it costs (Settings → Web search) */
    note?: string;
  };
  settings?: ProviderSetting[];
  /** A model with a shorter context than this is offered tools only when the chat asks: their definitions and results would crowd the conversation out */
  toolsFromContext?: number;
  /**
   * The provider's cheaper, lower-priority tier (service_tier: 'flex'), offered as the setting `flex` (flexTier in
   * presets/define.ts). priceFactor: the part of the list price it costs; serves: whether it takes a model (every
   * model when absent)
   */
  flex?: { priceFactor: number; serves?(modelId: string): boolean };
  /** The provider reads a PDF sent in a request as a document (else a PDF goes as its pages' images, or its text) */
  pdfInput?: boolean;
  /** Provider-specific request options (passed to transformRequest as req.providerOptions[preset.id]) */
  requestOptions?(ctx: RequestOptionsContext): Record<string, unknown> | undefined;
  /** The parameters its chat requests can carry, and what the app does with each */
  params: ParamList;
  /** Descriptive text for the UI */
  copy?: {
    /** Description of privacy: 'private' models */
    private?: string;
    /** Description of privacy: 'anonymized' models (relayed to third-party vendors) */
    relayed?: string;
    /** Description of privacy: 'device' and 'cloud' models */
    device?: string;
    cloud?: string;
    /** Notice shown when the list contains models relayed, or passed on to a cloud */
    relayedNote?: string;
    /** Notice on the model picker */
    pickerNote?: string;
    /** Extra note on this provider in the list of destinations (privacy) */
    destinationNote?: string;
    /** Rows added to the list of destinations */
    extraDestinations?: [string, string][];
  };
  /** The model list's path, where it is not the adapter's own */
  modelsPath?: string;
  /**
   * The models from an API of the server's own, where it has one that says more than the model list does; undefined:
   * none, and the list is read. `get` gives the JSON at a path (relative to the base URL), asked without the key
   */
  ownModels?(get: (path: string) => Promise<unknown>, cfg: ProviderConfig): Promise<ModelInfo[] | undefined>;
  /** A model of the provider's model list, as received; null for one the app does not list */
  mapModel?(raw: unknown, providerId: string): ModelInfo | null;
  transformRequest?(body: ChatBody, req: ChatRequest): ChatBody;
  /** What else a stream's event (as received) says, in the provider's own fields */
  parseExtra?(chunk: unknown, seen: Set<string>): ProviderEvent[];
  /** Read the balance etc. from response headers (the vault passes back the connection's responseHeaders) */
  readHeaders?(headers: Headers): ProviderEvent[];
  /** Balance API that takes the normal key (called through the key vault, on the provider's own host) */
  balanceApi?: BalanceApi;
}

export interface BalanceApi {
  /** Relative to the base URL */
  path: string;
  method?: 'GET' | 'POST';
  /** 'key': what is left of this key's spending limit, not the account balance */
  scope?: 'account' | 'key';
  /** The balance in USD; undefined when the answer has none (no limit, another currency) */
  read(json: unknown): number | undefined;
}

export interface ProviderAdapter {
  /** auth: passed only for providers whose model list needs a key (preset.modelsNeedKey) */
  listModels(cfg: ProviderConfig, preset: ProviderPreset, transport: Transport, auth?: AuthRef): Promise<ModelInfo[]>;
  chat(cfg: ProviderConfig, preset: ProviderPreset, auth: AuthRef | undefined, req: ChatRequest, transport: Transport): AsyncIterable<ProviderEvent>;
}
