// generate_image: lets a chat model create images with the default image model. Off by default; asks before running.
// Here: the tool's definition, the request it makes for its arguments, and its registration.
import type { Tool } from '../../../lib/tools/types';
import type { Conversation, MessageRecord } from '../../../lib/db/schema';
import type { ImageExtras, ImageParams, ImageReference } from '../records';
import { cleanFileName, extOf, extOfMime } from '../../../lib/paths';
import { userPath } from '../../../lib/model-path';
import { providerToolError } from '../../../lib/providers/errors';
import { TranslatedError } from '../../../lib/i18n';
import { conversations, writingOf } from '../../../state/conversations';
import { storeImages } from '../../../state/media';
import { registerToolProvider } from '../../../state/tool-registry';
import { claimWorkDir, conversationFile, conversationPath, inShell, modelPathOf, moveStep } from '../../files';
import { folderPath } from '../../../lib/db/catalog';
import { ImageApiError, hasOption, referenceMax, referenceRole, sizeOf, type ImageModelInfo } from './providers/common';
import { TAG_PRESETS, sentPrompt } from './presets';
import { imageSettings } from './settings';
import { callContext, imageModelFor, imageModels, imageReady, loadImageModels, promptRoom, promptTooLong, providerFor } from './models';
import { paramsFor } from './requests';
import { randomSeed, sentReferences } from './jobs';
import { recordImageUsage } from './cost';
import { t } from './messages';

export const GENERATE_IMAGE = 'generate_image';
const ASPECTS = ['1:1', '4:3', '3:4', '16:9', '9:16'];

export interface ImageToolInput {
  prompt: string;
  aspect_ratio?: string;
  negative_prompt?: string;
  /** Where to save it in the working folder, as file tools take paths ('assets/hero.png', '/user/game/assets/hero.png') */
  path?: string;
  /** Images to make it from: paths as file tools take them (offered while the image model takes them) */
  reference_images?: string[];
}

/** An image's width and height, by its file id */
export type ImageSizes = Record<string, { width: number; height: number }>;

/** What a call sent and what it cost, shown in full on its card */
export interface ImageToolRequest {
  /** The provider's name */
  provider: string;
  /** The prompt as sent (quality tags included) */
  prompt: string;
  negativePrompt?: string;
  aspectRatio?: string;
  resolution?: string;
  /** The size id, shown for sizes without an aspect ratio */
  size?: string;
  references?: ImageReference[];
  /** The model's own settings the user changed */
  extra?: ImageExtras;
  costUsd?: number;
  costEstimated?: boolean;
}

/** What a call keeps on its card (sizes: none in answers made before they were kept; model: the model's name) */
export interface ImageToolDetails {
  fileIds?: string[];
  sizes?: ImageSizes;
  deleted?: boolean;
  model?: string;
  blurred?: boolean;
  request?: ImageToolRequest;
}

export interface ImageToolRun {
  /**
   * paths: where they were saved, as the model sees them when inWorkDir (/user/…; else in the Files tab); asked: the
   * path asked for, as the model sees it, when they went to it; made: the working folder this made; sizes: those known
   */
  (
    input: ImageToolInput,
    signal: AbortSignal
  ): Promise<{ fileIds: string[]; sizes: ImageSizes; paths: string[]; asked?: string; inWorkDir: boolean; made?: string; model: string; blurred: boolean; request?: ImageToolRequest }>;
}

/**
 * The paths `count` images get from the path the model gave, without their extension (the image's type sets it):
 * 'assets/hero.png' → ['assets/hero'], or ['assets/hero-1', 'assets/hero-2'] for two
 */
export function imageStems(path: string, count: number): string[] {
  const stem = path.replace(/\.[^./]*$/, '');
  return count === 1 ? [stem] : Array.from({ length: count }, (_, i) => `${stem}-${i + 1}`);
}

/** The images' paths: '"/user/game/assets/hero.png"' */
const listed = (r: { paths: string[] }) => r.paths.map((n) => JSON.stringify(n)).join(', ');

/** Where the images went, for the model: the paths to load them by, why they differ from the path it asked for, and the folder they made */
function savedNote(r: { paths: string[]; asked?: string; inWorkDir: boolean; made?: string }): string {
  if (!r.inWorkDir) return `Saved as ${listed(r)}, outside any working folder. For a page to load one, move it into the working folder with ${moveStep()}.`;
  const { asked } = r;
  const stems = asked ? imageStems(asked, r.paths.length) : [];
  const differs = !!asked && r.paths.some((p, i) => extOf(p) !== extOf(asked) || p.slice(0, -extOf(p).length - 1) !== stems[i]);
  return `Saved in the working folder as ${listed(r)}: a page there loads one by its relative path.${
    differs ? " That is not exactly the path you gave: the extension follows the image's type, and a path already taken gets a number (nothing is replaced)." : ''
  }${r.made ? ` This made the working folder ${userPath(r.made)}.` : ''}`;
}

/** How to write the prompt for the image model (for the model only: English, like the descriptions) */
function promptAdvice(m: ImageToolModel | undefined): { how: string; param: string } {
  const limit = (m?.promptLimit ? ` Keep it within ${m.promptLimit} characters.` : '') + (m?.qualityTags ? ` The app adds the quality tags "${m.qualityTags}" itself; do not write them.` : '');
  return m?.promptStyle === 'tags'
    ? {
        how: `The image model is an anime model prompted with Danbooru tags: write the prompt as comma-separated Danbooru tags in English, with spaces instead of underscores and parentheses escaped with a backslash (hatsune miku \\(cosplay\\)), not as sentences. Start with the subject count (1girl, 1boy, ...), then the character and series if any, then appearance, clothing, pose, setting and style (e.g. "1girl, solo, long hair, school uniform, sitting, classroom, window, sunlight, smile").${limit}`,
        param: `Comma-separated Danbooru tags in English (spaces instead of underscores).${limit}`
      }
    : { how: `Write the prompt in English when possible, describing subject, style, composition and lighting.${limit}`, param: `A detailed description of the image, in English when possible.${limit}` };
}

/**
 * What the description tells the chat model about the image model: its prompt style, the room left, the quality tags
 * the app adds, and how many images it takes in, as what
 */
export type ImageToolModel = Pick<ImageModelInfo, 'promptStyle' | 'promptLimit'> & { qualityTags?: string; references?: { max: number; role: 'content' | 'style' } };

/** The reference_images parameter, for an image model that takes them (for the model only: English) */
function referencesParam(r: NonNullable<ImageToolModel['references']>) {
  const which = 'by path: images in the working folder or /attachments/ (attached to this conversation, or made in it)';
  return {
    type: 'array',
    items: { type: 'string' },
    maxItems: r.max,
    description:
      r.role === 'content'
        ? `Optional. Up to ${r.max} images to make it from, ${which}. Sent in this order; the prompt can name them "image 1", "image 2". Only when the user wants an image made from these (change this photo, put this person in that scene).`
        : `Optional. Up to ${r.max} images whose style it takes (not their content), ${which}.`
  };
}

export function makeImageTool(run: ImageToolRun, model?: ImageToolModel): Tool<ImageToolInput> {
  const advice = promptAdvice(model);
  return {
    name: GENERATE_IMAGE,
    get label() {
      return t('tool.label');
    },
    description: `Create an image from a text description with the user's image model and show it to the user. Use it only when the user asks for an image (a picture, an illustration, a photo, a diagram drawn as an image). ${advice.how} You cannot see the result, so do not describe it as if you could.`,
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: advice.param },
        aspect_ratio: { type: 'string', enum: ASPECTS, description: 'Optional. Width:height; default 1:1.' },
        negative_prompt: { type: 'string', description: 'Optional. Things the image should not contain.' },
        path: {
          type: 'string',
          description:
            'Optional. Where to save it in the working folder, e.g. "assets/hero.png", when a page there will load it; default a name from the time. The extension follows the image\'s type, and a path already taken gets a number. Without a working folder it is saved at /attachments/, unless the path makes one (/user/<folder>/…).'
        },
        ...(model?.references ? { reference_images: referencesParam(model.references) } : {})
      },
      required: ['prompt']
    },
    ...(model && !model.references ? { withheld: { reference_images: () => t('tool.noReferences') } } : {}),
    risk: 'network',
    summarize: (i) => i.prompt,
    prepare(raw) {
      const r = (raw ?? {}) as Record<string, unknown>;
      const prompt = typeof r.prompt === 'string' ? r.prompt.trim() : '';
      if (!prompt) throw new TranslatedError(() => t('tool.noPrompt'));
      const aspect = typeof r.aspect_ratio === 'string' && ASPECTS.includes(r.aspect_ratio) ? r.aspect_ratio : undefined;
      const negative = typeof r.negative_prompt === 'string' && r.negative_prompt.trim() ? r.negative_prompt.trim() : undefined;
      // Resolved when it runs: a file written before it may make the working folder
      const path = typeof r.path === 'string' && r.path.trim() ? r.path.trim() : undefined;
      const refs = Array.isArray(r.reference_images) ? [...new Set(r.reference_images.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()))].slice(0, 16) : [];
      return {
        prompt: prompt.slice(0, 7000),
        ...(aspect ? { aspect_ratio: aspect } : {}),
        ...(negative ? { negative_prompt: negative } : {}),
        ...(path ? { path } : {}),
        ...(refs.length ? { reference_images: refs } : {})
      };
    },
    async execute(input, ctx) {
      const r = await run(input, ctx.signal);
      return {
        // For the model only: English, like the descriptions
        content: `Created ${r.fileIds.length} image(s) with ${r.model}${input.reference_images?.length ? ` from ${input.reference_images.length} reference image(s)` : ''}; they are shown to the user.${r.blurred ? ' The provider blurred them (safe mode).' : ''} You cannot see them, so do not describe them as if you could. ${savedNote(r)}`,
        // sizes: the card shows each image in its shape; request: what was sent and what it cost (shown in full on the card)
        details: { fileIds: r.fileIds, sizes: r.sizes, model: r.model, blurred: r.blurred, request: r.request } satisfies ImageToolDetails
      };
    }
  };
}

/** The request the generate_image tool makes for an input (shown in full on its card before and after running) */
export function toolParams(conv: Conversation | undefined, input: Partial<ImageToolInput>): ImageParams {
  const base = paramsFor(conv, input.prompt ?? '');
  const m = imageModelFor(conv);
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
 * The images a chat model named as references (paths as file tools read them: in the working folder or
 * /attachments/; seen: the conversation's messages, this answer's too), by file id. Refused (by the path given) as file
 * tools refuse a path, and when one is a skill's file, which is not sent, or no image
 */
export async function toolReferenceIds(conv: Conversation, seen: readonly MessageRecord[], refs: string[]): Promise<string[]> {
  return Promise.all(
    refs.map(async (ref) => {
      const { file } = await conversationFile(conv, seen, ref);
      if (!file) throw new TranslatedError(() => (inShell() ? t('err.toolReferenceSkillSh', { ref }) : t('err.toolReferenceSkill', { ref })));
      if (file.kind !== 'image') throw new TranslatedError(() => t('err.toolReference', { ref }));
      return file.id;
    })
  );
}

async function runImageTool(conv: Conversation, history: MessageRecord[], messageId: string, input: ImageToolInput, signal: AbortSignal) {
  const now = convNow(conv);
  // With this answer so far: an image made earlier in it is one of the conversation's files
  const turn = writingOf(messageId)?.value;
  const seen = turn ? [...history, turn] : history;
  // Refused before anything is sent
  const save = input.path ? await imageSavePath(now, seen, input.path) : undefined;
  if (!imageModels.value.length) await loadImageModels();
  const model = imageModelFor(conv);
  const ids = await toolReferenceIds(conv, seen, input.reference_images ?? []);
  const role = referenceRole(model) ?? 'content';
  const p: ImageParams = { ...toolParams(conv, input), ...(ids.length ? { references: ids.map((fileId) => ({ fileId, role })) } : {}) };
  // The app's own errors and the provider's are read by the chat model in English (TranslatedError)
  if (!p.model) throw new TranslatedError(() => t('err.modelsFailed'));
  const tooLong = promptTooLong(p);
  if (tooLong) throw tooLong;
  const provider = providerFor(p.providerId);
  const r = await sentReferences(provider, model, p)
    .then((refs) => provider.generate({ ...p, prompt: sentPrompt(p) }, model, callContext(p.providerId, signal), refs))
    .catch((e: unknown) => {
      throw e instanceof ImageApiError ? providerToolError(e.error) : e;
    });
  if (!r.images.length) throw new TranslatedError(() => (r.violations ? t('err.policy') : t('err.noImage')));
  // The folder a path names is made once there are images to save in it
  const had = folderPath(now.workDirId);
  const dir = had || (save?.makes ? await claimWorkDir(conv.id, save.makes) : '');
  const stems = save ? imageStems(save.path, r.images.length) : undefined;
  const parts = await storeImages(now, messageId, r.images, stems?.map((s, i) => `${s}.${extOfMime(r.images[i].type || 'image/png')}`), dir);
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
      provider: provider.label,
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

// Chat models can create images when the user turned it on (needs the image provider's key)
registerToolProvider({
  id: 'images',
  label: () => t('settings.title'),
  tools: ({ conv, messageId, history }) => {
    if (!imageSettings.value.value.imageTool || !imageReady.value) return [];
    // Load the model list now, so the approval card can name the model and its price
    if (!imageModels.value.length) void loadImageModels();
    const m = imageModelFor(conv);
    const p = toolParams(conv, {});
    const role = referenceRole(m);
    return [
      makeImageTool(
        (input, signal) => runImageTool(conv, history, messageId, input, signal),
        m && { promptStyle: m.promptStyle, promptLimit: promptRoom(p), qualityTags: p.qualityTags?.text, ...(role ? { references: { max: referenceMax(m), role } } : {}) }
      )
    ];
  }
});
