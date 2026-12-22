import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { pendingApprovals, resolveApproval, waitForApproval } from './approvals';
import { DEFAULT_SETTINGS, settings } from './settings';
import type { Tool } from '../lib/tools/types';

const tool = (name: string, extra: Partial<Tool> = {}): Tool => ({
  name,
  label: name,
  description: '',
  parameters: {},
  risk: 'network',
  summarize: () => '',
  prepare: (x) => x,
  execute: async () => ({ content: '' }),
  ...extra
});
const ask = (toolCallId: string, t: Tool, signal = new AbortController().signal, input: unknown = {}) => waitForApproval({ toolCallId, tool: t, input, signal }, answer);
const answer = { id: 'm', conversationId: 'c' };

beforeEach(() => {
  settings.value = DEFAULT_SETTINGS;
  pendingApprovals.value = {};
});

describe('tool approvals', () => {
  it('shows a pending approval until it is answered', async () => {
    const p = ask('c1', tool('web_search'));
    expect(pendingApprovals.value).toEqual({ c1: { conversationId: 'c', messageId: 'm', toolName: 'web_search', canAlwaysAllow: true } });
    await resolveApproval('c1', { approved: true });
    expect(await p).toEqual({ approved: true });
    expect(pendingApprovals.value).toEqual({});
    expect(settings.value.toolPermissions.web_search).toBe(DEFAULT_SETTINGS.toolPermissions.web_search);
  });

  it('"always allow" sets the tool to allow', async () => {
    const p = ask('c1', tool('generate_image'));
    await resolveApproval('c1', { approved: true, always: true });
    await p;
    expect(settings.value.toolPermissions.generate_image).toBe('allow');
  });

  it('never lets one press always allow calls that must ask or tools allowed only in settings', async () => {
    const write = tool('write_file', { alwaysAsk: (i: { path: string }) => i.path.startsWith('/skills/') });
    const p1 = ask('c1', write, undefined, { path: '/skills/a/SKILL.md' });
    const p2 = ask('c2', tool('fetch_url', { allowOnlyInSettings: true }));
    const p3 = ask('c3', write, undefined, { path: 'a.txt' });
    expect(pendingApprovals.value.c1!.canAlwaysAllow).toBe(false);
    expect(pendingApprovals.value.c2!.canAlwaysAllow).toBe(false);
    expect(pendingApprovals.value.c3!.canAlwaysAllow).toBe(true);
    await resolveApproval('c1', { approved: true, always: true });
    await resolveApproval('c2', { approved: true, always: true });
    await Promise.all([p1, p2]);
    expect(settings.value.toolPermissions.write_file).toBeUndefined();
    await resolveApproval('c3', { approved: true });
    await p3;
    expect(settings.value.toolPermissions.fetch_url).toBe('ask');
  });

  it('"always allow" on a call that asks as a setting does sets that setting, and a call asked about every time offers none', async () => {
    // As bash's plan says: a line whose only asks are deletes asks as deleting files does; one that changes a skill, every time
    const bash = tool('bash', { asksAfterPlan: (plan: { asks: boolean }) => plan.asks, allowsAs: (plan: { allowsAs?: string }) => plan.allowsAs });
    const p1 = waitForApproval({ toolCallId: 'c1', tool: bash, input: {}, plan: { asks: true, allowsAs: 'delete_files' }, signal: new AbortController().signal }, answer);
    const p2 = waitForApproval({ toolCallId: 'c2', tool: bash, input: {}, plan: { asks: true }, signal: new AbortController().signal }, answer);
    expect(pendingApprovals.value.c1).toMatchObject({ toolName: 'delete_files', canAlwaysAllow: true });
    expect(pendingApprovals.value.c2).toMatchObject({ toolName: 'bash', canAlwaysAllow: false });
    await resolveApproval('c1', { approved: true, always: true });
    await resolveApproval('c2', { approved: true, always: true });
    await Promise.all([p1, p2]);
    expect(settings.value.toolPermissions).toMatchObject({ delete_files: 'allow' });
    expect(settings.value.toolPermissions.bash).toBeUndefined();
  });

  it('denies a pending approval when the reply is stopped', async () => {
    const ctrl = new AbortController();
    const p = ask('c1', tool('web_search'), ctrl.signal);
    ctrl.abort();
    expect(await p).toMatchObject({ approved: false });
    expect(pendingApprovals.value).toEqual({});
  });
});
