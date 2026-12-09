import type { AuthRef, MediaPart, ToolDefinition, Transport } from '../providers/types';

export type ToolRisk = 'read' | 'write' | 'exec' | 'network';
export type Permission = 'allow' | 'ask' | 'deny';

export interface ToolSource {
  url: string;
  title?: string;
  snippet?: string;
}

export interface ToolResult {
  /** Content passed to the model */
  content: string;
  /** Files shown to the model as themselves with the content (an image, a PDF), when the model takes them */
  media?: MediaPart[];
  /** For display only (not passed to the model) */
  details?: unknown;
  /** Items shown as sources */
  sources?: ToolSource[];
  isError?: boolean;
}

export interface ToolContext {
  signal: AbortSignal;
  /** The call being run: a tool that asks the user something while it runs shows it on this call's card */
  toolCallId: string;
  transport: Transport;
  /** Key reference for the external service (undefined when no key is set or it is locked, i.e. send without a key) */
  authFor(serviceId: string): AuthRef | undefined;
}

export interface Tool<I = any> {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  risk: ToolRisk;
  /** What happens until the user chooses in settings ('ask' when not given); the settings page shows the same */
  defaultPermission?: Permission;
  /** Whether this call always asks the user, whatever the settings or "always allow" say (e.g. deleting a file) */
  alwaysAsk?(input: I): boolean;
  /** "Always allow" is chosen only in settings, not with one press on the approval card (e.g. fetch_url) */
  allowOnlyInSettings?: boolean;
  /**
   * The tool asks the user itself, every time, somewhere the app cannot answer for them (e.g. fetch_file, in the
   * fetch page): the app does not ask again, but "deny" in the settings still blocks it
   */
  confirmsItself?: boolean;
  /**
   * Its calls change nothing, ask the user nothing while they run and need no earlier call's result (reading, listing,
   * searching): one the settings let run without asking runs at the same time as the calls of its step next to it
   * that may too. A tool with a plan that asks (asksAfterPlan) never sets it
   */
  parallel?: boolean;
  /**
   * For a tool a conversation seldom needs: what it does in one line, sent in place of its definition until the model
   * loads it with load_tools or calls it (deferred.ts)
   */
  deferred?: string;
  /**
   * Parameters the tool takes in another setup but not in this one (left out of parameters): what a call that gives one
   * is told instead of "unknown parameter", why and the next step (e.g. reference images with an image model that takes none)
   */
  withheld?: Record<string, () => string>;
  /** Summary shown on the approval card (e.g. the search query) */
  summarize(input: I): string;
  /** Repair and validate broken arguments. Throws if there is a problem */
  prepare(raw: unknown): I;
  /**
   * Before the user is asked: what the call will do, for its approval card (a file's new text beside its current one),
   * from what prepare cannot read; throws why it can only fail, and then the user is not asked
   */
  plan?(input: I): Promise<unknown>;
  /**
   * For a tool whose changes are known only once it has run where it changes nothing (bash): its plan is made for every
   * call, also one it may make without asking, and the user is asked, every time, when this says so of the plan
   */
  asksAfterPlan?(plan: unknown): boolean;
  /**
   * For a call that asks as another tool does (a bash line that runs Python, as run_javascript): that tool, whose
   * setting "Always allow" on the call's card sets
   */
  allowsAs?(plan: unknown): string | undefined;
  execute(input: I, ctx: ToolContext): Promise<ToolResult>;
}

export function toDefinition(t: Tool): ToolDefinition {
  return { name: t.name, description: t.description, parameters: t.parameters };
}
