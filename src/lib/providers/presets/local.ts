// The server on the user's own machine (Ollama, LM Studio, llama.cpp's server, vLLM, ...): OpenAI-compatible, at the
// address the user sets (endpoints.ts loopback). What Ollama, LM Studio and llama.cpp's server say of their models in an
// API of their own is read first (own-models.on-use.ts); another server is read as a build-time one
import { CHAT_COMPLETIONS_PARAMS } from '../apis';
import type { ParamList } from '../types';
import { builtin, definePreset, SUGGESTIONS } from './define';
import { t as tp } from './messages';

const params: ParamList = {
  ...CHAT_COMPLETIONS_PARAMS,
  reasoning_effort: { offered: "the levels the server gives for a model; 'none' for one that Ollama says thinks" }
};

export const localPreset = definePreset(builtin('local'), {
  reasoningResend: 'never',
  params,
  ownModels: (get, cfg) => import('../own-models.on-use').then((m) => m.ownModels(get, cfg)),
  // A model here is the user's own machine at work, often with a short context: what costs it much is off until asked for
  toolsFromContext: 8000,
  settings: [
    {
      key: SUGGESTIONS,
      get label() {
        return tp('local.suggestions');
      },
      get desc() {
        return tp('local.suggestionsDesc');
      },
      default: false
    }
  ],
  copy: {
    get device() {
      return tp('local.device');
    },
    get cloud() {
      return tp('local.cloud');
    },
    get relayedNote() {
      return tp('local.cloudNote');
    }
  },
  // Nothing to warn of: no account, no spending. The vault's own note says the key is optional
  keyGuide: undefined,
  // Not reaching it: not running, or not allowing this site (each server has its own switch)
  get corsHint() {
    return tp('local.corsHint', { origin: globalThis.location?.origin ?? '' });
  }
});
