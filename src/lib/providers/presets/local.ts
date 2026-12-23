// The server on the user's own machine (Ollama, LM Studio, llama.cpp's server, vLLM, ...): OpenAI-compatible, at the
// address the user sets (endpoints.ts loopback). What Ollama and LM Studio say of their models in an API of their own is
// read first (own-models.on-use.ts); another server is read as a build-time one
import { CHAT_COMPLETIONS_PARAMS } from '../apis';
import { builtin, definePreset } from './define';
import { t as tp } from './messages';

export const localPreset = definePreset(builtin('local'), {
  reasoningResend: 'never',
  params: CHAT_COMPLETIONS_PARAMS,
  ownModels: (get, cfg) => import('../own-models.on-use').then((m) => m.ownModels(get, cfg)),
  // Nothing to warn of: no account, no spending. The vault's own note says the key is optional
  keyGuide: undefined,
  // Not reaching it: not running, or not allowing this site (each server has its own switch)
  get corsHint() {
    return tp('local.corsHint', { origin: globalThis.location?.origin ?? '' });
  }
});
