---
name: provider-audit
description: Compare each provider's current official API docs with the app's parameter lists, request code and model-list mapping, and report what changed (new, changed or removed parameters, retired models, stale comments, capabilities the model list gives that the code does not read). Use before a release, when bumping a provider's API or adding a provider or model family, monthly, or when the owner asks for a provider audit (docs/principles.md §4).
---

# Provider audit

Proposes changes; applies none. The rules it checks are the three in docs/principles.md §4: what a provider's API can be asked for, the user can ask for; a model's capabilities come from its model list; a connection's settings hold for every request.

## Where the app keeps each provider

- **Parameter lists** (`params`, offered / auto / out): chat in each preset (`src/lib/providers/presets/*.ts`; the lists each API shares, Chat Completions, Responses, Anthropic's and Gemini's, in `src/lib/providers/apis.ts`), images in `src/features/media/image/providers/*.ts`, videos in `src/features/media/video/providers/*.ts`. Their tests: `src/lib/providers/params.test.ts`, `src/features/media/params.test.ts`.
- **Request code**: `buildChatBody` + the preset's `transformRequest` / `requestOptions`, `buildAnthropicBody`, `buildGeminiBody`, each media provider's `generate` / `start`.
- **Model-list mapping**: each preset's `mapModel`, each media provider's `map…Model`; the default models' test entries in `params.test.ts` (`ENTRY`).

## Steps

1. **Pick the providers**: those the owner names, else every one below. One subagent per few providers is fine; give each the paths above and its doc URLs.
2. **Read the current docs** of each provider (the URLs below; if one moved, find the current page and say so). Read the request reference and, where there is one, the model list's reference and the deprecations page. Note the date read.
3. **Compare**, for each request kind the app makes (chat, image, video):
   - parameters the docs list for something the app does that the parameter list lacks; entries whose name, values or place changed; entries the docs no longer have;
   - server tool versions (Anthropic's `web_search_*`, Gemini's `google_search`, OpenRouter's `openrouter:web_search`, Groq's `browser_search`): a newer version than the one the request code sends, which models take it, what it adds to the response that the adapter would have to read or send back, and whether the version sent is retired;
   - `out` entries whose reason is no longer true ("not documented", "the model list gives no levels", a model that is retired);
   - comments in the request code and the mapping that the docs now contradict;
   - fields the model list now gives (efforts, thinking types, vision, sizes, durations, frames) that `mapModel` does not read, and name patterns or tables a list field could replace;
   - retired or retiring models the app still names (default models, price tables, patterns, tests, `scripts/mock`), with their dates;
   - connection settings (OpenRouter routing, flex tier) that an image or video request now takes but does not send.
4. **Check the default models** each preset names still exist and are not retiring; for the OpenAI-style lists that say nothing of capabilities, that the name patterns still match the newest family.
5. **Report** to the owner, per provider, newest first: what changed in the docs (with the URL), what the app does today (file and line), the proposed change, and which rule of §4 it serves. Order by what the user loses: a parameter that cannot be asked for, a model that fails, a setting not sent, then stale text. End with the `out` entries still marked "not yet offered", grouped by importance.

## Docs

- **Anthropic**: https://platform.claude.com/docs/en/api/messages, https://platform.claude.com/docs/en/api/models-list, https://platform.claude.com/docs/en/build-with-claude/effort, https://platform.claude.com/docs/en/build-with-claude/thinking, https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool, https://platform.claude.com/docs/en/about-claude/model-deprecations
- **OpenAI**: https://developers.openai.com/api/reference/resources/responses/methods/create, https://developers.openai.com/api/reference/resources/images/methods/edit, https://developers.openai.com/api/docs/models, https://developers.openai.com/api/docs/guides/image-generation, https://developers.openai.com/api/docs/deprecations
- **Gemini**: https://aistudio.google.com/api-reference/generate-content/generate-content.md, https://aistudio.google.com/api-reference/models, https://aistudio.google.com/docs/thinking, https://aistudio.google.com/docs/omni.md
- **DeepSeek**: https://api-docs.deepseek.com/api/create-chat-completion, https://api-docs.deepseek.com/guides/thinking_mode
- **Groq**: https://console.groq.com/docs/api-reference, https://console.groq.com/docs/reasoning, https://console.groq.com/docs/deprecations
- **Venice**: https://docs.venice.ai/api-reference/endpoint/chat/completions, https://docs.venice.ai/api-reference/endpoint/models/list, https://docs.venice.ai/api-reference/endpoint/image/generate, https://docs.venice.ai/api-reference/endpoint/image/multi-edit, https://docs.venice.ai/api-reference/endpoint/video/queue, https://docs.venice.ai/overview/deprecations, https://docs.venice.ai/changelog
- **OpenRouter**: https://openrouter.ai/docs/api-reference/parameters, https://openrouter.ai/docs/features/provider-routing, https://openrouter.ai/docs/guides/overview/multimodal/image-generation, https://openrouter.ai/docs/guides/overview/multimodal/video-generation
- **NanoGPT**: https://docs.nano-gpt.com
- **DeepInfra**: https://docs.deepinfra.com/chat/overview
- **Cerebras**: https://inference-docs.cerebras.ai/api-reference/chat-completions
- **Novita**: https://docs.novita.ai/api-reference/model-apis-llm-create-chat-completion
- **Chutes**: https://chutes.ai/docs
- **Together**: https://docs.together.ai/reference/chat-completions-1, https://docs.together.ai/docs/inference/chat/reasoning, https://docs.together.ai/docs/serverless/models, https://docs.together.ai/docs/deprecations
- **Tavily** (web search): https://docs.tavily.com/documentation/api-reference/endpoint/search
