import { beforeAll, describe, expect, it, vi } from 'vitest';
import { OUTSIDE_CONTENT_NOTE, contributedBuiltinWebSearch, contributedNotes, contributedTools, permissionOf, registerToolProvider, systemPromptFor, toolGroups, withNotes } from './tool-registry';
import { DEFAULT_SETTINGS, settings } from './settings';
import type { Tool } from '../lib/tools/types';
import type { Conversation, MessageRecord } from '../lib/db/schema';
import type { ModelInfo } from '../lib/providers/types';
import { estimateTokens } from '../lib/chat/context';
import { LOAD_TOOLS, stepTools } from '../lib/tools/deferred';
import { fake, matching } from '../test-fakes';

/** A string matching re, as an expectation's field (vitest types its matchers as any) */

const conv = fake<Conversation>({ id: 'c' });
const instructions = { user: 'Be brief.', folder: '' };
const model = (capabilities: ModelInfo['capabilities']) => fake<ModelInfo>({ capabilities });

describe('system prompt', () => {
  it('sends the user’s instructions, then the working folder’s AGENTS.md, then the note on outside content, whatever the model and the settings', () => {
    const both = { user: 'Be brief.', folder: '## AGENTS.md\nUse tabs.' };
    expect(systemPromptFor(both)).toBe(`Be brief.\n\n## AGENTS.md\nUse tabs.\n\n${OUTSIDE_CONTENT_NOTE}`);
    expect(systemPromptFor({ user: '', folder: '' })).toBe(OUTSIDE_CONTENT_NOTE);
    expect(OUTSIDE_CONTENT_NOTE).toMatch(/exactly that; a search query holds only the words the search needs\. Fetch only addresses /);
  });
  it('gives them today’s date on this device in a note, the same in every language, and keeps it out of the system prompt', () => {
    vi.useFakeTimers({ now: new Date(2026, 10, 28, 23, 59) });
    try {
      const ctx = { conv, messageId: 'm', model: model({ webSearch: true }), history: [] };
      expect(systemPromptFor(instructions)).toBe(`Be brief.\n\n${OUTSIDE_CONTENT_NOTE}`);
      expect(contributedNotes(ctx).date).toBe("Today's date: 2026-11-28 (Saturday).");
      expect(contributedNotes({ ...ctx, model: model({}) }).date).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
  it('keeps the notes with the user’s message a reply answers, in place of the ones it had', () => {
    const user = fake<MessageRecord>({ id: 'u', role: 'user', parts: [], notes: { old: 'x' } });
    expect(withNotes({ conv, messageId: 'm', model: model({ tools: true }), history: [user] }).notes).toEqual({ date: matching(/^Today's date: /) });
    expect(withNotes({ conv, messageId: 'm', model: model({}), history: [user] })).not.toHaveProperty('notes');
  });
});

describe('a chat’s tool options', () => {
  const tool = (name: string) => fake<Tool>({ name, label: name.toUpperCase(), description: `does ${name}`, parameters: { type: 'object' }, risk: 'read' });
  // Registered for these tests only (the registry is shared: the tests above must not see them)
  beforeAll(() => {
    registerToolProvider({ id: 'test-a', label: () => 'A', tools: () => [tool('a1'), tool('a2')], note: () => 'note A' });
    registerToolProvider({ id: 'test-b', label: () => 'B', tools: () => [tool('b1')], note: () => 'note B', builtinWebSearch: () => 'auto' });
  });
  /** Chat c1 has the tools in `off` turned off */
  let off: string[] = [];
  const ctx = (id: string) => ({ conv: { ...conv, id, ...(id === 'c1' ? { options: { off } } : {}) }, messageId: 'm', model: model({ tools: true }), history: [] });
  const names = (id: string) => contributedTools(ctx(id)).map((x) => x.name);
  /** The groups' notes (not the date) */
  const notes = (id: string) => {
    const { date: _date, ...rest } = contributedNotes(ctx(id));
    return rest;
  };

  it('offers everything by default, and lists each group with what it costs', () => {
    expect(names('c0')).toEqual(['a1', 'a2', 'b1']);
    const groups = toolGroups(ctx('c0'));
    expect(groups.map((g) => [g.id, g.label, g.tools.map((x) => x.name)])).toEqual([['test-a', 'A', ['a1', 'a2']], ['test-b', 'B', ['b1']]]);
    expect(groups[0]!.tools.every((x) => x.tokens > 0)).toBe(true);
  });

  it('leaves out a tool or a whole group, and a group’s note and built-in search once all of it is off', () => {
    off = ['a1'];
    expect(names('c1')).toEqual(['a2', 'b1']);
    expect(notes('c1')).toEqual({ 'test-a': 'note A', 'test-b': 'note B' });
    off = ['a1', 'a2', 'test-b'];
    expect(names('c1')).toEqual([]);
    expect(notes('c1')).toEqual({});
    expect(contributedBuiltinWebSearch(ctx('c1'))).toBe('off');
    // Other chats are not touched
    expect(names('c0')).toEqual(['a1', 'a2', 'b1']);
  });

  it('offers none by default to a local model loaded with a short context, lists them all the same, and offers them once the chat asks', () => {
    const local = { ...ctx('c4'), model: { ...model({ tools: true }), providerId: 'local', contextLength: 4096 } };
    expect(contributedTools(local)).toEqual([]);
    expect(contributedNotes(local).date).toBeUndefined();
    expect(toolGroups(local).map((g) => g.id)).toEqual(['test-a', 'test-b']);
    const asked = { ...local, conv: { ...local.conv, options: { tools: true as const } } };
    expect(contributedTools(asked).map((x) => x.name)).toEqual(['a1', 'a2', 'b1']);
  });

  it('leaves out the tools set to “Don’t use”, with the note of a group that has none left', () => {
    settings.value = { ...settings.value, toolPermissions: { ...settings.value.toolPermissions, a1: 'deny', b1: 'deny' } };
    try {
      expect(names('c3')).toEqual(['a2']);
      expect(toolGroups(ctx('c3')).map((g) => g.tools.map((x) => x.name))).toEqual([['a2']]);
      expect(notes('c3')).toEqual({ 'test-a': 'note A' });
      expect(contributedBuiltinWebSearch(ctx('c3'))).toBe('off');
    } finally {
      settings.value = { ...settings.value, toolPermissions: DEFAULT_SETTINGS.toolPermissions };
    }
  });

  it('asks or not as the settings say; “Don’t use” holds even for a call that always asks or a tool that asks itself', () => {
    const perms = (p: Record<string, 'allow' | 'ask' | 'deny'>) => (settings.value = { ...settings.value, toolPermissions: p });
    const always = { ...tool('del'), alwaysAsk: (i: { path: string }) => i.path.startsWith('/skills/') };
    const itself = { ...tool('fetch'), confirmsItself: true };
    try {
      perms({ del: 'allow', fetch: 'ask' });
      expect([permissionOf(always, { path: '/skills/a' }), permissionOf(always, { path: 'a' }), permissionOf(itself, {}), permissionOf({ ...tool('x'), defaultPermission: 'allow' }, {})]).toEqual(['ask', 'allow', 'allow', 'allow']);
      perms({ del: 'deny', fetch: 'deny' });
      expect([permissionOf(always), permissionOf(always, { path: '/skills/a' }), permissionOf(itself)]).toEqual(['deny', 'deny', 'deny']);
    } finally {
      settings.value = { ...settings.value, toolPermissions: DEFAULT_SETTINGS.toolPermissions };
    }
  });
});

describe('deferred tools in a chat', () => {
  const tool = (name: string, deferred?: string) => fake<Tool>({ name, label: name, description: `does ${name} `.repeat(40), parameters: { type: 'object' }, risk: 'read', deferred });
  beforeAll(() => registerToolProvider({ id: 'test-d', label: () => 'D', tools: () => [tool('d0'), tool('d1', 'Does d1.'), tool('d2', 'Does d2.')] }));
  const ctx = { conv: { ...conv, id: 'cd' }, messageId: 'm', model: model({ tools: true }), history: [] };

  it('costs its line until loaded, and one set to “Don’t use” is neither listed nor loadable', () => {
    const [d0, d1] = toolGroups(ctx).find((g) => g.id === 'test-d')!.tools;
    expect(d1!.tokens).toBe(estimateTokens('- d1: Does d1.'));
    expect(d0!.tokens).toBeGreaterThan(d1!.tokens * 10);
    settings.value = { ...settings.value, toolPermissions: { ...settings.value.toolPermissions, d2: 'deny' } };
    try {
      const { sent, callable } = stepTools(contributedTools(ctx), new Set());
      const load = sent.find((x) => x.name === LOAD_TOOLS)!;
      expect(load.description).toContain('- d1: Does d1.');
      expect(load.description).not.toContain('d2');
      expect(callable.map((x) => x.name)).not.toContain('d2');
    } finally {
      settings.value = { ...settings.value, toolPermissions: DEFAULT_SETTINGS.toolPermissions };
    }
  });
});
