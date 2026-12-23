// Tools sent on demand: a tool a conversation seldom needs (Tool.deferred) goes with each request as one line in
// load_tools' description, not as its whole definition, until the model loads it or calls it. Once loaded it is sent
// in full for the rest of the conversation; which ones are loaded is read from the conversation's messages, so a
// reload, a later answer and Continue keep them
import type { MessageRecord } from '../db/schema';
import { TranslatedError } from '../i18n';
import { estimateTokens } from '../chat/context';
import { toDefinition, type Tool } from './types';
import { t } from './messages';
import { args, array, oneOf } from './args';
import { isRecord } from '../parse';

export const LOAD_TOOLS = 'load_tools';

/** How a deferred tool is listed until it is loaded */
export const deferredLine = (tool: Tool) => `- ${tool.name}: ${tool.deferred}`;

/** About what tools cost to send with each request: their definitions, or a deferred one's line until it is loaded */
export const toolTokens = (tools: Tool[]): number => tools.reduce((n, x) => n + estimateTokens(x.deferred ? deferredLine(x) : JSON.stringify(toDefinition(x))), 0);

/**
 * The tools these messages loaded: those named in a load_tools call that ran, and every tool called (a deferred tool
 * called without loading is loaded by that call, so its definition comes with the next step even when its arguments
 * were wrong)
 */
export function loadedTools(messages: MessageRecord[]): Set<string> {
  const out = new Set<string>();
  for (const m of messages) {
    for (const p of m.parts) {
      if (p.type !== 'tool') continue;
      if (p.name !== LOAD_TOOLS) out.add(p.name);
      else if (p.state === 'output-available') {
        const names = isRecord(p.input) ? p.input.names : undefined;
        if (Array.isArray(names)) for (const n of names) if (typeof n === 'string') out.add(n);
      }
    }
  }
  return out;
}

function makeLoadTool(deferred: Tool[], loaded: Set<string>, withheld: Withheld): Tool<{ names: string[] }> {
  const names = deferred.map((x) => x.name);
  const a = args(LOAD_TOOLS, { names: array(oneOf(names)) });
  return {
    name: LOAD_TOOLS,
    get label() {
      return t('load.label');
    },
    // Every deferred tool, loaded or not: loading one leaves the description as it was (prompt cache)
    description: `More tools you can use, not loaded yet: call load_tools with the names of those you need, and call them from your next step on:\n${deferred.map(deferredLine).join('\n')}`,
    parameters: a.schema,
    risk: 'read',
    defaultPermission: 'allow',
    parallel: true,
    summarize: (i) => i.names.join(', '),
    prepare(raw) {
      // A tool not offered now is refused saying why, not as a name that is not in the list
      const given = isRecord(raw) && Array.isArray(raw.names) ? Array.from<unknown>(raw.names) : [];
      const why = given.flatMap((n) => (typeof n === 'string' && Object.hasOwn(withheld, n) ? [withheld[n]] : []));
      if (why.length) throw new TranslatedError(() => why.join(' '));
      const asked = [...new Set(a.parse(raw).names)];
      if (!asked.length) throw new TranslatedError(() => t('load.none', { names: names.join(', ') }));
      return { names: asked };
    },
    async execute(i) {
      // In the order asked; each name is a deferred tool's (the parse takes no other)
      const lines = i.names.flatMap((n) => deferred.filter((x) => x.name === n).map((x) => (loaded.has(n) ? `${deferredLine(x)} (loaded already)` : deferredLine(x))));
      return { content: `Loaded for the rest of the conversation, to call from your next step on:\n${lines.join('\n')}` };
    }
  };
}

/** Tools a conversation has in another setup but not now, by name: why, and the next step (told to a call of one) */
export type Withheld = Record<string, string>;

/**
 * The tools of a step. sent: those whose definitions go with the request (each tool not deferred, then load_tools
 * while any is deferred, then the deferred ones loaded). callable: those a call may name, every one (a deferred tool
 * called without loading runs when its arguments fit, as small models do this). withheld: what load_tools says of
 * a tool not offered now
 */
export function stepTools(all: Tool[], loaded: Set<string>, withheld: Withheld = {}): { sent: Tool[]; callable: Tool[] } {
  const deferred = all.filter((x) => x.deferred);
  if (!deferred.length) return { sent: all, callable: all };
  const load = makeLoadTool(deferred, loaded, withheld);
  return {
    sent: [...all.filter((x) => !x.deferred), load, ...deferred.filter((x) => loaded.has(x.name))],
    callable: [...all, load]
  };
}
