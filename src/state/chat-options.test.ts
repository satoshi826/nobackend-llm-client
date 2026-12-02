import { afterEach, describe, expect, it } from 'vitest';
import { earlierReasoningOf, sendsReasoningBack } from './chat-options';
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
    expect(earlierReasoningOf('openai', 'gpt-6.2-sol')).toBe('never');
    expect(sendsReasoningBack(c, 'openai', 'gpt-6.2-sol')).toBe(false);
  });

  it('lets the user turn it off, or on for a chat, but never where the provider requires it or takes none', () => {
    settings.value = { ...DEFAULT_SETTINGS, resendReasoning: false };
    expect(sendsReasoningBack(c, 'anthropic', 'claude-sonnet-5-5')).toBe(false);
    expect(sendsReasoningBack(c, 'deepseek', 'deepseek-flash')).toBe(true);
    const on = { options: { resendReasoning: true } };
    expect(sendsReasoningBack(on, 'openrouter', 'qwen/qwen3.6-plus')).toBe(true);
    expect(sendsReasoningBack(on, 'openai', 'gpt-6.2-sol')).toBe(false);
    expect(sendsReasoningBack({ options: { resendReasoning: false } }, 'deepseek', 'deepseek-flash')).toBe(true);
  });
});
