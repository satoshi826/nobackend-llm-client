import { afterEach, describe, expect, it } from 'vitest';
import { earlierReasoningOf, sendsReasoningBack, thinkingSteps, toolsOff } from './chat-options';
import type { ModelInfo } from '../lib/providers/types';
import { DEFAULT_SETTINGS, settings } from './settings';

const c = {};

describe('sending earlier reasoning back', () => {
  afterEach(() => {
    settings.value = DEFAULT_SETTINGS;
  });

  it('follows what the model needs by default: always where required, where it helps, nowhere else', () => {
    expect(earlierReasoningOf('deepseek', 'deepseek-flash')).toBe('required');
    expect(sendsReasoningBack(c, 'deepseek', 'deepseek-flash')).toBe(true);
    expect(sendsReasoningBack(c, 'anthropic', 'claude-sonnet-5-5')).toBe(true);
    expect(sendsReasoningBack(c, 'openrouter', 'moonshotai/kimi-k2-thinking')).toBe(true);
    expect(sendsReasoningBack(c, 'openrouter', 'qwen/qwen3.6-plus')).toBe(false);
    // OpenAI's reasoning models read their encrypted reasoning; its models that do not reason have none
    expect(sendsReasoningBack(c, 'openai', 'gpt-6.2-sol')).toBe(true);
    expect(sendsReasoningBack(c, 'openai', 'gpt-4.1')).toBe(false);
    expect(earlierReasoningOf('gemini', 'gemini-4-hydrogen')).toBe('never');
    expect(sendsReasoningBack(c, 'gemini', 'gemini-4-hydrogen')).toBe(false);
  });

  it('lets the user turn it off, or on for a chat, but never where the provider requires it or takes none', () => {
    settings.value = { ...DEFAULT_SETTINGS, resendReasoning: false };
    expect(sendsReasoningBack(c, 'anthropic', 'claude-sonnet-5-5')).toBe(false);
    expect(sendsReasoningBack(c, 'deepseek', 'deepseek-flash')).toBe(true);
    const on = { options: { resendReasoning: true } };
    expect(sendsReasoningBack(on, 'openrouter', 'qwen/qwen3.6-plus')).toBe(true);
    expect(sendsReasoningBack(on, 'gemini', 'gemini-4-hydrogen')).toBe(false);
    expect(sendsReasoningBack({ options: { resendReasoning: false } }, 'deepseek', 'deepseek-flash')).toBe(true);
  });
});

describe('tools off by default', () => {
  const model = (extra: Partial<ModelInfo>, providerId = 'local'): ModelInfo => ({ providerId, id: 'm', name: 'm', capabilities: { tools: true }, source: 'fetched', ...extra });

  it('are for a model on this machine with a short context, or whose server refused them, unless the chat asks for them', () => {
    expect(toolsOff({}, model({ contextLength: 4096 }))).toBe('short');
    expect(toolsOff({}, model({ contextLength: 8192 }))).toBeNull();
    // Not loaded yet: how long is not known
    expect(toolsOff({}, model({}))).toBeNull();
    expect(toolsOff({}, model({ contextLength: 32768, refusesTools: true }))).toBe('refused');
    expect(toolsOff({ options: { tools: true } }, model({ contextLength: 4096, refusesTools: true }))).toBeNull();
    // It has none to turn off
    expect(toolsOff({}, model({ contextLength: 4096, capabilities: {} }))).toBeNull();
    expect(toolsOff({}, model({ contextLength: 4096 }, 'venice'))).toBeNull();
  });
});

describe("the thinking control's steps", () => {
  it('orders the levels from off to the most, whatever order the provider lists them in, and marks the default only when it is a level', () => {
    expect(thinkingSteps({ reasoningEffort: ['max', 'xhigh', 'high', 'low', 'none'], defaultEffort: 'none' })).toEqual({ levels: ['none', 'low', 'high', 'xhigh', 'max'], default: 'none' });
    expect(thinkingSteps({ reasoningEffort: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high' })).toEqual({ levels: ['low', 'medium', 'high', 'xhigh'], default: 'high' });
    expect(thinkingSteps({ reasoningEffort: ['low', 'high'], defaultEffort: 'medium' })).toEqual({ levels: ['low', 'high'] });
    // A level of the provider's own goes after the ones the app knows
    expect(thinkingSteps({ reasoningEffort: ['ultra', 'low'] }).levels).toEqual(['low', 'ultra']);
    expect(thinkingSteps(undefined)).toEqual({ levels: [] });
  });
});
