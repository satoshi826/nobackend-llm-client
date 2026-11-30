import { beforeAll, describe, expect, it, vi } from 'vitest';
import { OUTSIDE_CONTENT_NOTE, contributedBuiltinWebSearch, contributedSystemNotes, contributedTools, permissionOf, registerToolProvider, systemPromptFor, toolGroups } from './tool-registry';
import { DEFAULT_SETTINGS, settings } from './settings';
import { setChatOptions, moveChatOptions, chatOptionsOf } from './chat-options';
import type { Tool } from '../lib/tools/types';
import type { Conversation, MessageRecord } from '../lib/db/schema';
import type { ModelInfo } from '../lib/providers/types';
import { estimateTokens } from '../lib/chat/context';
import { LOAD_TOOLS, stepTools } from '../lib/tools/deferred';

const conv = { systemPrompt: 'Be brief.' } as Conversation;
const model = (capabilities: ModelInfo['capabilities']) => ({ capabilities }) as ModelInfo;

describe('system prompt', () => {
  it('tells models that may see outside content to treat it as data, after the user’s own prompt', () => {
    const withTools = systemPromptFor({ conv, messageId: 'm', model: model({ tools: true }), history: [] });
    expect(withTools.startsWith('Be brief.')).toBe(true);
    expect(withTools.endsWith(OUTSIDE_CONTENT_NOTE)).toBe(true);
    const attached = [{ attachments: [{ fileId: 'f' }] }] as unknown as MessageRecord[];
    expect(systemPromptFor({ conv, messageId: 'm', model: model({}), history: attached })).toContain(OUTSIDE_CONTENT_NOTE);
  });
  it('gives them today’s date on this device, the same in every language', () => {
    vi.useFakeTimers({ now: new Date(2026, 10, 28, 23, 59) });
    try {
      expect(systemPromptFor({ conv, messageId: 'm', model: model({ webSearch: true }), history: [] })).toBe(`Be brief.\n\nToday's date: 2026-11-28 (Saturday).\n\n${OUTSIDE_CONTENT_NOTE}`);
    } finally {
      vi.useRealTimers();
    }
  });
  it('leaves it out of a plain chat with no tools, search or files', () => {
    expect(systemPromptFor({ conv, messageId: 'm', model: model({}), history: [] })).toBe('Be brief.');
  });
});

describe('a chat’s tool options', () => {
  const tool = (name: string) => ({ name, label: name.toUpperCase(), description: `does ${name}`, parameters: { type: 'object' }, risk: 'read' }) as unknown as Tool;
  // Registered for these tests only (the registry is shared: the tests above must not see them)
  beforeAll(() => {
    registerToolProvider({ id: 'test-a', label: () => 'A', tools: () => [tool('a1'), tool('a2')], systemNote: () => 'note A' });
    registerToolProvider({ id: 'test-b', label: () => 'B', tools: () => [tool('b1')], systemNote: () => 'note B', builtinWebSearch: () => 'auto' });
  });
  const ctx = (id: string) => ({ conv: { ...conv, id } as Conversation, messageId: 'm', model: model({ tools: true }), history: [] });
  const names = (id: string) => contributedTools(ctx(id)).map((x) => x.name);

  it('offers everything by default, and lists each group with what it costs', () => {
    expect(names('c0')).toEqual(['a1', 'a2', 'b1']);
    const groups = toolGroups(ctx('c0'));
    expect(groups.map((g) => [g.id, g.label, g.tools.map((x) => x.name)])).toEqual([['test-a', 'A', ['a1', 'a2']], ['test-b', 'B', ['b1']]]);
    expect(groups[0].tools.every((x) => x.tokens > 0)).toBe(true);
  });

  it('leaves out a tool or a whole group, and a group’s note and built-in search once all of it is off', () => {
    setChatOptions('c1', { off: new Set(['a1']) });
    expect(names('c1')).toEqual(['a2', 'b1']);
    expect(contributedSystemNotes(ctx('c1'))).toBe('note A\n\nnote B');
    setChatOptions('c1', { off: new Set(['a1', 'a2', 'test-b']) });
    expect(names('c1')).toEqual([]);
    expect(contributedSystemNotes(ctx('c1'))).toBe('');
    expect(contributedBuiltinWebSearch(ctx('c1'))).toBe('off');
    // Other chats are not touched
    expect(names('c0')).toEqual(['a1', 'a2', 'b1']);
  });

  it('leaves out the tools set to “Don’t use”, with the note of a group that has none left', () => {
    settings.value = { ...settings.value, toolPermissions: { ...settings.value.toolPermissions, a1: 'deny', b1: 'deny' } };
    try {
      expect(names('c3')).toEqual(['a2']);
      expect(toolGroups(ctx('c3')).map((g) => g.tools.map((x) => x.name))).toEqual([['a2']]);
      expect(contributedSystemNotes(ctx('c3'))).toBe('note A');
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

  it('moves the new chat’s options to the chat it becomes', () => {
    setChatOptions('draft-x', { maxTokens: 2000 });
    moveChatOptions('draft-x', 'c2');
    expect(chatOptionsOf('c2').maxTokens).toBe(2000);
    expect(chatOptionsOf('draft-x').maxTokens).toBeNull();
  });
});

describe('deferred tools in a chat', () => {
  const tool = (name: string, deferred?: string) => ({ name, label: name, description: `does ${name} `.repeat(40), parameters: { type: 'object' }, risk: 'read', deferred }) as unknown as Tool;
  beforeAll(() => registerToolProvider({ id: 'test-d', label: () => 'D', tools: () => [tool('d0'), tool('d1', 'Does d1.'), tool('d2', 'Does d2.')] }));
  const ctx = { conv: { ...conv, id: 'cd' } as Conversation, messageId: 'm', model: model({ tools: true }), history: [] };

  it('costs its line until loaded, and one set to “Don’t use” is neither listed nor loadable', () => {
    const [d0, d1] = toolGroups(ctx).find((g) => g.id === 'test-d')!.tools;
    expect(d1.tokens).toBe(estimateTokens('- d1: Does d1.'));
    expect(d0.tokens).toBeGreaterThan(d1.tokens * 10);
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
