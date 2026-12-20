import { describe, expect, it } from 'vitest';
import { LOAD_TOOLS, loadedTools, stepTools } from './deferred';
import type { Tool, ToolContext } from './types';
import type { MessageRecord } from '../db/schema';
import type { Part, ToolState } from '../providers/types';
import { setLang } from '../i18n';
import { fake } from '../../test-fakes';

const tool = (name: string, deferred?: string): Tool => ({
  name,
  label: name,
  description: `does ${name} at length`,
  parameters: { type: 'object' },
  risk: 'read',
  ...(deferred ? { deferred } : {}),
  summarize: () => name,
  prepare: (raw) => raw,
  execute: async () => ({ content: '' })
});
const all = [tool('read'), tool('move', 'Moves a file.'), tool('write'), tool('remove', 'Removes a file.')];
const msg = (parts: Part[]): MessageRecord => ({ id: 'a', conversationId: 'c', parentId: null, role: 'assistant', parts, createdAt: 0, status: 'done' });
const call = (name: string, state: ToolState, input?: unknown): Part => ({ type: 'tool', toolCallId: name, name, argsText: '', state, input });

describe('deferred tools', () => {
  it('sends each tool not deferred, then load_tools listing the deferred ones in a line each, then those loaded', () => {
    const none = stepTools(all, new Set());
    expect(none.sent.map((x) => x.name)).toEqual(['read', 'write', LOAD_TOOLS]);
    const load = none.sent[2]!;
    expect(load.description).toContain('\n- move: Moves a file.\n- remove: Removes a file.');
    expect(load.parameters).toMatchObject({ properties: { names: { items: { enum: ['move', 'remove'] } } } });
    // Every tool can be called, a deferred one not loaded too
    expect(none.callable.map((x) => x.name)).toEqual(['read', 'move', 'write', 'remove', LOAD_TOOLS]);
    // Loaded: sent in full, after load_tools, whose description stays the same (prompt cache)
    const one = stepTools(all, new Set(['remove']));
    expect(one.sent.map((x) => x.name)).toEqual(['read', 'write', LOAD_TOOLS, 'remove']);
    expect(one.sent[2]!.description).toBe(load.description);
    // Without deferred tools nothing changes
    expect(stepTools([all[0]!], new Set()).sent.map((x) => x.name)).toEqual(['read']);
  });

  it('refuses a name that is not a deferred tool as an argument check does, listing them', () => {
    setLang('en');
    try {
      const load = stepTools(all, new Set()).sent[2]!;
      expect(() => load.prepare({ names: ['delete'] })).toThrow('Parameter "names[0]" must be one of: "move", "remove".');
      expect(() => load.prepare({ names: [] })).toThrow('Name the tools to load: move, remove.');
      // One the conversation has in another setup: why it is not here now
      const withheld = stepTools(all, new Set(), { delete: 'delete comes with a folder.' }).sent[2]!;
      expect(() => withheld.prepare({ names: ['move', 'delete'] })).toThrow('delete comes with a folder.');
    } finally {
      setLang('ja');
    }
  });

  it('says which it loaded and what each does', async () => {
    const load = stepTools(all, new Set(['move'])).sent[2]!;
    const input = load.prepare({ names: ['remove', 'move', 'remove'] });
    expect(input).toEqual({ names: ['remove', 'move'] });
    const r = await load.execute(input, fake<ToolContext>({}));
    expect(r.content).toBe('Loaded for the rest of the conversation, to call from your next step on:\n- remove: Removes a file.\n- move: Moves a file. (loaded already)');
  });

  it('counts as loaded what a load_tools call that ran named, and every tool called', () => {
    const loaded = loadedTools([
      msg([call(LOAD_TOOLS, 'output-available', { names: ['move'] }), call(LOAD_TOOLS, 'output-error', { names: ['x'] })]),
      msg([{ type: 'text', text: 'hi' }, call('remove', 'output-error', {})])
    ]);
    expect([...loaded].sort()).toEqual(['move', 'remove']);
  });
});
