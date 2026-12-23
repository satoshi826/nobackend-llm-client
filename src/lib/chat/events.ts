// Applies ProviderEvents to the draft message (parts)
import type { Part, ProviderEvent } from '../providers/types';
import type { MessageRecord } from '../db/schema';
import { t } from './messages';
import { inEnglish } from '../i18n';
import { noteError } from '../error-log';
import { answerErrorText } from '../providers/errors';

export interface BlockMap {
  /** ProviderEvent index → position in the parts array */
  [index: number]: number;
}

/** The part a block's events go to; none for a block that never started */
function blockPart(msg: MessageRecord, blocks: BlockMap, index: number): Part | undefined {
  const at = blocks[index];
  return at === undefined ? undefined : msg.parts[at];
}

/** Apply one event to the draft message (mutates the message; otherwise written like a pure function) */
export function applyEvent(msg: MessageRecord, ev: ProviderEvent, blocks: BlockMap): void {
  switch (ev.type) {
    case 'text-start':
    case 'reasoning-start': {
      const part: Part = { type: ev.type === 'text-start' ? 'text' : 'reasoning', text: '', state: 'streaming' };
      blocks[ev.index] = msg.parts.push(part) - 1;
      break;
    }
    case 'text-delta':
    case 'reasoning-delta': {
      const p = blockPart(msg, blocks, ev.index);
      if (p?.type === 'text' || p?.type === 'reasoning') p.text += ev.delta;
      break;
    }
    case 'text-end':
    case 'reasoning-end': {
      const p = blockPart(msg, blocks, ev.index);
      if (p?.type !== 'text' && p?.type !== 'reasoning') break;
      p.state = 'done';
      if (p.type === 'reasoning' && ev.type === 'reasoning-end' && ev.signature) p.signature = ev.signature;
      break;
    }
    case 'tool-call-start': {
      blocks[ev.index] = msg.parts.push({ type: 'tool', toolCallId: ev.toolCallId, name: ev.name, argsText: '', state: 'input-streaming' }) - 1;
      break;
    }
    case 'tool-call-delta': {
      const p = blockPart(msg, blocks, ev.index);
      if (p?.type === 'tool') p.argsText += ev.argsDelta;
      break;
    }
    case 'tool-call-end': {
      const p = blockPart(msg, blocks, ev.index);
      if (p?.type === 'tool') {
        p.input = ev.input;
        const error = ev.parseError;
        p.state = error ? 'output-error' : 'input-available';
        if (error) {
          const text = () => t('events.parseError', { error });
          p.error = text();
          p.modelError = inEnglish(text);
        }
      }
      break;
    }
    case 'source': {
      if (!msg.parts.some((p) => p.type === 'source' && p.url === ev.url)) {
        msg.parts.push({ type: 'source', url: ev.url, title: ev.title, snippet: ev.snippet });
      }
      break;
    }
    case 'server-tool': {
      const { type: _t, ...fields } = ev;
      const p = msg.parts.find((x) => x.type === 'server-tool' && x.id === ev.id);
      if (p) Object.assign(p, fields);
      else msg.parts.push({ type: 'server-tool', ...fields });
      break;
    }
    case 'provider-content': {
      msg.parts.push({ ...ev });
      break;
    }
    case 'usage': {
      msg.meta = { ...msg.meta, usage: ev.usage, costUsd: ev.costUsd ?? msg.meta?.costUsd };
      break;
    }
    // The end of a request, not of the answer: calls it made may still run, and another request follow (runner.ts)
    case 'done': {
      msg.meta = { ...msg.meta, finishReason: ev.reason };
      break;
    }
    case 'error': {
      msg.status = ev.error.kind === 'aborted' ? 'aborted' : 'error';
      if (ev.error.kind !== 'aborted') {
        const { kind, hint, detail, status } = ev.error;
        msg.error = { kind, message: answerErrorText(ev.error), hint, detail, status };
        noteError({ source: 'chat', kind: ev.error.kind, status: ev.error.status, provider: msg.meta?.providerId, message: ev.error.message });
      }
      break;
    }
    case 'start':
    case 'account':
    case 'tools-refused':
    case 'image': // stored by the runner (needs storage), see runner.ts
      break;
  }
}
