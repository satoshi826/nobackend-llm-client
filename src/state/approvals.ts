// Tool calls waiting for the user's approval
import { signal } from '@preact/signals';
import { type ApprovalDecision, type ApprovalRequest } from '../lib/chat/runner';
import type { MessageRecord } from '../lib/db/schema';
import { saveSettings, settings } from './settings';
import { t } from './messages';

/**
 * By tool call; conversationId, messageId: the answer that waits; toolName: the setting "Always allow" sets (the call's tool's, or the one it asks as); plan: what
 * the tool's plan says the call will do (kept here only, never stored)
 */
export const pendingApprovals = signal<Record<string, { conversationId: string; messageId: string; toolName: string; canAlwaysAllow: boolean; plan?: unknown }>>({});
const approvalResolvers = new Map<string, (d: ApprovalDecision) => void>();

export function waitForApproval(req: ApprovalRequest, answer: Pick<MessageRecord, 'id' | 'conversationId'>): Promise<ApprovalDecision> {
  return new Promise((resolve) => {
    const done = (d: ApprovalDecision) => {
      approvalResolvers.delete(req.toolCallId);
      const next = { ...pendingApprovals.value };
      delete next[req.toolCallId];
      pendingApprovals.value = next;
      resolve(d);
    };
    approvalResolvers.set(req.toolCallId, done);
    const as = req.tool.allowsAs?.(req.plan);
    pendingApprovals.value = {
      ...pendingApprovals.value,
      [req.toolCallId]: { conversationId: answer.conversationId, messageId: answer.id, toolName: as ?? req.tool.name, canAlwaysAllow: !req.tool.alwaysAsk?.(req.input) && (!!as || !req.tool.asksAfterPlan?.(req.plan)) && !req.tool.allowOnlyInSettings, plan: req.plan }
    };
    req.signal.addEventListener('abort', () => done({ approved: false, reason: t('approval.stopped') }), { once: true });
  });
}

/** Answer from the approval card. "Always allow" sets that tool's setting to allow */
export async function resolveApproval(toolCallId: string, d: ApprovalDecision) {
  const p = pendingApprovals.value[toolCallId];
  if (d.approved && d.always && p?.canAlwaysAllow) await saveSettings({ toolPermissions: { ...settings.value.toolPermissions, [p.toolName]: 'allow' } });
  approvalResolvers.get(toolCallId)?.(d);
}
