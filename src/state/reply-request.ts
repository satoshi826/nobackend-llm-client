// What a reply's requests are made from: the tools, the system prompt, the messages and how they are sent. Shared by a
// reply and by a summary the chat's own model writes, whose request then starts with the chat's last one.
import type { Conversation, MessageRecord } from '../lib/db/schema';
import type { ChatParams, ModelInfo, ProviderConfig } from '../lib/providers/types';
import type { RunOptions } from '../lib/chat/runner';
import { getPreset } from '../lib/providers/registry';
import { settings } from './settings';
import { authFor } from './keys';
import { modelOf } from './models';
import { chatOptionsOf, sendsReasoningBack } from './chat-options';
import { contributedBuiltinWebSearch, contributedDynamicTools, contributedTools, contributedWithheld, systemPromptFor, type ToolProviderContext } from './tool-registry';
import { providerOptionsFor } from './request-helpers';
import { instructionsFor } from './instructions';

/**
 * The request's parameters: the temperature from settings, and this chat's answer length and reasoning effort; an
 * effort chosen for another model goes only if this one takes it (else the model's own default); with the model's
 * list not here, as chosen
 */
function replyParams(conv: Conversation, model: ModelInfo | undefined): ChatParams | undefined {
  const o = chatOptionsOf(conv);
  const effort = o.reasoningEffort && (!model || model.capabilities.reasoningEffort?.includes(o.reasoningEffort)) ? o.reasoningEffort : undefined;
  const p: ChatParams = {
    ...(settings.value.temperature != null ? { temperature: settings.value.temperature } : {}),
    ...(o.maxTokens ? { maxTokens: o.maxTokens } : {}),
    ...(effort ? { reasoningEffort: effort } : {})
  };
  return Object.keys(p).length ? p : undefined;
}

/** The run options of a reply (messageId: the answer's) to history, with the model `modelId` of the provider `cfg` */
export async function replyRequest(
  conv: Conversation,
  cfg: ProviderConfig,
  modelId: string,
  history: MessageRecord[],
  messageId: string
): Promise<Pick<RunOptions, 'provider' | 'preset' | 'auth' | 'model' | 'history' | 'systemPrompt' | 'params' | 'providerOptions' | 'webSearch' | 'imageOutput' | 'media' | 'contextLength' | 'maxOutputTokens' | 'resendReasoning' | 'cacheKey' | 'tools' | 'dynamicTools' | 'withheldTools'>> {
  const model = modelOf(cfg.id, modelId);
  // Tools, system prompt notes and built-in search come from the features through the tool registry
  const toolCtx: ToolProviderContext = { conv, messageId, model, history };
  // The provider's own web search, when the web feature chose that route
  const nativeSearch = contributedBuiltinWebSearch(toolCtx);
  return {
    provider: cfg,
    preset: getPreset(cfg.id),
    auth: authFor(cfg.id),
    model: modelId,
    history,
    systemPrompt: systemPromptFor(await instructionsFor(conv)),
    params: replyParams(conv, model),
    providerOptions: providerOptionsFor(cfg.id, 'chat', nativeSearch),
    webSearch: nativeSearch === 'off' ? undefined : nativeSearch,
    imageOutput: !!model?.capabilities.imageOutput,
    media: { vision: !!model?.capabilities.vision, pdf: !!getPreset(cfg.id).pdfInput },
    contextLength: model?.contextLength,
    maxOutputTokens: model?.maxOutputTokens,
    resendReasoning: sendsReasoningBack(conv, cfg.id, modelId),
    cacheKey: conv.id,
    tools: contributedTools(toolCtx),
    dynamicTools: (turn) => contributedDynamicTools(toolCtx, turn),
    withheldTools: (turn) => contributedWithheld(toolCtx, turn)
  };
}
