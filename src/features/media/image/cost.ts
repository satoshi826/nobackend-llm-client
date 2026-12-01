// What image requests cost: the estimate before sending, and the usage recorded after.
import * as repo from '../../../lib/db/repo';
import type { Conversation } from '../../../lib/db/schema';
import type { ImageParams } from '../records';
import { recordUsage } from '../../../state/request-helpers';
import { generationCost } from './providers/common';
import { imageProviderOf } from './providers/types';
import { imageModelOf } from './models';

/** What a request costs (estimate; undefined when unknown) */
export function estimateCost(p: ImageParams): number | undefined {
  return p.op === 'generate' ? generationCost(p, imageModelOf(p.providerId, p.model)) : imageProviderOf(p.providerId)?.editCost?.(p);
}

/** Record an image job: the cost the provider reported, else the estimate (also counted in the conversation's total) */
export function recordImageUsage(conv: Conversation, p: ImageParams, count: number, reported?: number): number | undefined {
  const est = reported ?? estimateCost({ ...p, variants: count });
  recordUsage({ id: repo.newId(), conversationId: conv.id, providerId: p.providerId, model: p.model || p.op, kind: 'image', costUsd: est, costEstimated: reported === undefined, temporary: conv.temporary });
  return est;
}
