// The server on the user's own machine (Ollama, LM Studio, llama.cpp's server, vLLM, ...): OpenAI-compatible, at the
// address the user sets (endpoints.ts loopback). Its model list says nothing of capabilities, as a build-time one's.
import { CHAT_COMPLETIONS_PARAMS } from '../apis';
import { ENDPOINTS } from '../endpoints';
import { definePreset } from './define';
import { t as tp } from './messages';

export const localPreset = definePreset(ENDPOINTS.local, {
  reasoningResend: 'never',
  params: CHAT_COMPLETIONS_PARAMS,
  // Nothing to warn of: no account, no spending. The vault's own note says the key is optional
  keyGuide: undefined,
  // Not reaching it: not running, or not allowing this site (each server has its own switch)
  get corsHint() {
    return tp('local.corsHint', { origin: globalThis.location?.origin ?? '' });
  }
});
