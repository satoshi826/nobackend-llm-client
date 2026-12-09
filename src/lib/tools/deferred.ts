// Tools sent on demand: a tool a conversation seldom needs (Tool.deferred) goes with each request as one line in
// load_tools' description, not as its whole definition, until the model loads it or calls it. Once loaded it is sent
// in full for the rest of the conversation; which ones are loaded is read from the conversation's messages, so a
// reload, a later answer and Continue keep them
import type { MessageRecord } from '../db/schema';
import { TranslatedError } from '../i18n';
import type { Tool } from './types';
import { t } from './messages';

export const LOAD_TOOLS = 'load_tools';

/** How a deferred tool is listed until it is loaded */
export const deferredLine = (tool: Tool) => `- ${tool.name}: ${tool.deferred}`;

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
        const names = (p.input as { names?: unknown } | undefined)?.names;
        if (Array.isArray(names)) for (const n of names) if (typeof n === 'string') out.add(n);
      }
    }
  }
  return out;
}

function makeLoadTool(deferred: Tool[], loaded: Set<string>): Tool<{ names: string[] }> {
  const names = deferred.map((x) => x.name);
  return {
    name: LOAD_TOOLS,
    get label() {
      return t('load.label');
    },
    // Every deferred tool, loaded or not: loading one leaves the description as it was (prompt cache)
    description: `Load these tools before using them; each can then be called from your next step on:\n${deferred.map(deferredLine).join('\n')}`,
    parameters: { type: 'object', properties: { names: { type: 'array', items: { type: 'string', enum: names } } }, required: ['names'] },
    risk: 'read',
    defaultPermission: 'allow',
    parallel: true,
    summarize: (i) => i.names.join(', '),
    prepare(raw) {
      const asked = [...new Set((raw as { names: string[] }).names)];
      if (!asked.length) throw new TranslatedError(() => t('load.none', { names: names.join(', ') }));
      return { names: asked };
    },
    async execute(i) {
      const lines = i.names.map((n) => {
        const tool = deferred.find((x) => x.name === n)!;
        return loaded.has(n) ? `${deferredLine(tool)} (loaded already)` : deferredLine(tool);
      });
      return { content: `Loaded for the rest of the conversation, to call from your next step on:\n${lines.join('\n')}` };
    }
  };
}

/**
 * The tools of a step. sent: those whose definitions go with the request (each tool not deferred, then load_tools
 * while any is deferred, then the deferred ones loaded). callable: those a call may name, every one (a deferred tool
 * called without loading runs when its arguments fit, as small models do this)
 */
export function stepTools(all: Tool[], loaded: Set<string>): { sent: Tool[]; callable: Tool[] } {
  const deferred = all.filter((x) => x.deferred);
  if (!deferred.length) return { sent: all, callable: all };
  const load = makeLoadTool(deferred, loaded);
  return {
    sent: [...all.filter((x) => !x.deferred), load, ...deferred.filter((x) => loaded.has(x.name))],
    callable: [...all, load]
  };
}
