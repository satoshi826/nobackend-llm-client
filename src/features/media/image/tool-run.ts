// What a generate_image call does: the request it makes for its arguments (shown in full on its card), where it saves,
// the reference images it names, and running it.
import type { Conversation, MessageRecord } from '../../../lib/db/schema';
import type { ImageParams } from '../records';
import { cleanFileName, extOfMime } from '../../../lib/paths';
import { userPath } from '../../../lib/model-path';
import { ProviderFailure, providerToolError } from '../../../lib/providers/errors';
import { TranslatedError } from '../../../lib/i18n';
import { conversations, liveMessages } from '../../../state/conversations';
import { storeImages } from '../../../state/media';
import { claimWorkDir, conversationFile, conversationPath, modelPathOf } from '../../files/logic';
import { folderPath } from '../../../lib/db/catalog';
import { hasOption, referenceMax, referenceRole, sizeOf, type ImageModelInfo } from './providers/common';
import { TAG_PRESETS, sentPrompt } from './presets';
import { imageModels, isUsersImageModel, loadImageModels, namedImageModel, promptRoom, promptTooLong } from './models';
import { paramsWith } from './params';
import { generate, randomSeed } from './jobs';
import { recordImageUsage } from './cost';
import { modelRef, providerName } from '../state';
import { imageBookmarks } from './settings';
import { imageStems, type ImageToolInput, type ImageToolModel } from './tool';
import { t } from './messages';

/** The request the generate_image tool makes for an input with a model (shown in full on its card before and after running) */
export function toolParams(m: ImageModelInfo | undefined, input: Partial<ImageToolInput>): ImageParams {
  const base = paramsWith(m, input.prompt ?? '');
  // The aspect the chat model asked for, in image mode's tier (when the image model has that aspect)
  const asked = input.aspect_ratio ? sizeOf(m, { aspectRatio: input.aspect_ratio, resolution: base.resolution }) : undefined;
  const sized = asked && asked.aspect === input.aspect_ratio ? { size: asked.id, aspectRatio: asked.aspect, resolution: asked.tier } : {};
  // Without a negative prompt of the chat model's own, a tag family's recommended one
  const negative = input.negative_prompt || (m?.family ? TAG_PRESETS[m.family].negative : '') || undefined;
  return { ...base, ...sized, variants: 1, negativePrompt: hasOption(m, 'negativePrompt') ? negative : undefined, seed: hasOption(m, 'seed') ? randomSeed() : undefined, enhancePrompt: false };
}

/** The chat as it is now: a file written earlier in this answer may have made its working folder */
const convNow = (conv: Conversation) => conversations.value.find((c) => c.id === conv.id) ?? conv;

/**
 * Where generate_image saves at the path a model gave ('assets/hero.png', cleaned as write_file cleans names): its
 * path in the working folder, and the folder it makes when the chat has none (/user/<folder>/…). Refused as file tools
 * refuse a write, and where a write asks the user (a skill's folder), which the tool's card can't show
 */
export async function imageSavePath(conv: Conversation, seen: readonly MessageRecord[], raw: string): Promise<{ path: string; makes?: string }> {
  const w = await conversationPath(conv, seen, raw, 'write', { canAsk: false });
  if (w.store !== 'work') throw new Error(`generate_image saves only in the working folder, not at ${raw}`);
  return { path: cleanFileName(w.inner, 'png'), makes: w.makes };
}

/**
 * Where a call saves, before it runs: the path it asks for, else the working folder; undefined when that is the Files
 * tab. Throws as imageSavePath does
 */
export async function plannedSavePath(conv: Conversation, asked: string | undefined): Promise<string | undefined> {
  const now = convNow(conv);
  const save = asked ? await imageSavePath(now, [], asked) : undefined;
  const dir = folderPath(now.workDirId) || save?.makes;
  return dir ? userPath(dir + (save?.path ?? '')) : undefined;
}

/**
 * The images a chat model named as references (paths as file tools read them: in the working folder or
 * /attachments/; seen: the conversation's messages, this answer's too), by file id. Refused (by the path given) as file
 * tools refuse a path, and when one is a skill's file, which is not sent, or no image
 */
export async function toolReferenceIds(conv: Conversation, seen: readonly MessageRecord[], refs: string[]): Promise<string[]> {
  return Promise.all(
    refs.map(async (ref) => {
      const { file } = await conversationFile(conv, seen, ref);
      if (!file) throw new TranslatedError(() => t('err.toolReferenceSkill', { ref }));
      if (file.kind !== 'image') throw new TranslatedError(() => t('err.toolReference', { ref }));
      return file.id;
    })
  );
}

export async function runImageTool(conv: Conversation, history: MessageRecord[], messageId: string, input: ImageToolInput, signal: AbortSignal) {
  const now = convNow(conv);
  // With this answer so far: an image made earlier in it is one of the conversation's files
  const turn = liveMessages.get(messageId);
  const seen = turn ? [...history, turn] : history;
  // Refused before anything is sent
  const save = input.path ? await imageSavePath(now, seen, input.path) : undefined;
  if (!imageModels.value.length) await loadImageModels();
  const model = namedImageModel(conv, input.model);
  const ids = await toolReferenceIds(conv, seen, input.reference_images ?? []);
  const role = referenceRole(model) ?? 'content';
  const p: ImageParams = { ...toolParams(model, input), ...(ids.length ? { references: ids.map((fileId) => ({ fileId, role })) } : {}) };
  // The app's own errors and the provider's are read by the chat model in English (TranslatedError)
  if (!p.model) throw new TranslatedError(() => t('err.modelsFailed'));
  const tooLong = promptTooLong(p);
  if (tooLong) throw tooLong;
  const r = await generate(p, signal).catch((e: unknown) => {
    throw e instanceof ProviderFailure ? providerToolError(e.error) : e;
  });
  if (!r.images.length) throw new TranslatedError(() => (r.violations ? t('err.policy') : t('err.noImage')));
  // The folder a path names is made once there are images to save in it
  const had = folderPath(now.workDirId);
  const dir = had || (save?.makes ? await claimWorkDir(conv.id, save.makes) : '');
  const stems = save ? imageStems(save.path, r.images.length) : undefined;
  const parts = await storeImages(now, messageId, r.images, stems?.map((s, i) => `${s}.${extOfMime(r.images[i]?.type || 'image/png')}`), dir);
  const cost = recordImageUsage(now, p, r.images.length, r.costUsd);
  return {
    fileIds: parts.map((x) => x.fileId),
    sizes: Object.fromEntries(parts.flatMap((x) => (x.width && x.height ? [[x.fileId, { width: x.width, height: x.height }]] : []))),
    paths: parts.map((x) => modelPathOf(conv.id, seen, x.fileId) ?? x.name),
    ...(save ? { asked: userPath(dir + save.path) } : {}),
    inWorkDir: !!dir,
    ...(dir !== had ? { made: dir } : {}),
    model: model?.name ?? p.model,
    blurred: !!r.blurred,
    request: {
      provider: providerName(p.providerId),
      prompt: sentPrompt(p),
      negativePrompt: p.negativePrompt,
      aspectRatio: p.aspectRatio,
      resolution: p.resolution,
      size: p.size,
      references: p.references,
      extra: p.extra,
      costUsd: cost,
      costEstimated: r.costUsd === undefined
    }
  };
}

/** What generate_image is told of a model, by the name a call gives or the conversation's (undefined until the model lists load, which this starts) */
export function imageToolModel(conv: Conversation, name?: string): ImageToolModel | undefined {
  if (!imageModels.value.length) void loadImageModels();
  const m = namedImageModel(conv, name);
  if (!m) return undefined;
  const p = toolParams(m, {});
  const role = referenceRole(m);
  return { name: m.name, asks: !isUsersImageModel(conv, name), notes: imageModels.value.flatMap((x) => (x !== m && !x.offline && imageBookmarks.value[modelRef(x)]?.trim()) || []), promptStyle: m.promptStyle, promptLimit: promptRoom(p), qualityTags: p.qualityTags?.text, ...(role ? { references: { max: referenceMax(m), role, ...(m.references?.content?.required ? { required: true } : {}) } } : {}) };
}
