// generate_image: lets a chat model create images with the default image model. Off by default; asks before running.
// Here: the tool's definition and its registration (on the first screen: it is sent with every request); what a call
// does is in tool-run.ts.
import type { Tool } from '../../../lib/tools/types';
import { args, array, oneOf, optional, string } from '../../../lib/tools/args';
import type { ImageExtras, ImageReference } from '../records';
import { extOf } from '../../../lib/paths';
import { userPath } from '../../../lib/model-path';
import { TranslatedError } from '../../../lib/i18n';
import { registerToolProvider } from '../../../state/tool-registry';
import type { ImageModelInfo } from './providers/common';
import { ASPECTS, imageSettings } from './settings';
import { imageReady } from '../state';
import { loadRuntime, runtime } from '../lazy';
import { t } from './messages';

export const GENERATE_IMAGE = 'generate_image';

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
  if (!r.inWorkDir) return `Saved as ${listed(r)}, outside any working folder. For a page to load one, move it into the working folder with \`mv\` (bash).`;
  const { asked } = r;
  const stems = asked ? imageStems(asked, r.paths.length) : [];
  const differs = !!asked && r.paths.some((p, i) => extOf(p) !== extOf(asked) || p.slice(0, -extOf(p).length - 1) !== stems[i]);
  return `Saved in the working folder as ${listed(r)}: a page there loads one by its relative path.${
    differs ? " That is not exactly the path you gave: the extension follows the image's type, and a path already taken gets a number (nothing is replaced)." : ''
  }${r.made ? ` This made the working folder ${userPath(r.made)}.` : ''}`;
}

/**
 * What the chat model is told of the image model: its prompt style, the room left, the quality tags the app adds, and
 * how many images it takes in, as what
 */
export type ImageToolModel = Pick<ImageModelInfo, 'promptStyle' | 'promptLimit'> & { qualityTags?: string; references?: { max: number; role: 'content' | 'style' } };

/**
 * The note on the image model generate_image uses (for the model only: English, like the descriptions): how to write
 * its prompt and what reference images it takes. A note, not the tool's definition, so the definition stays the same
 * when the image model changes or the model lists load (a prompt cache keeps serving it)
 */
export function imageModelNote(m: ImageToolModel): string {
  const limit = (m.promptLimit ? ` Keep it within ${m.promptLimit} characters.` : '') + (m.qualityTags ? ` The app adds the quality tags "${m.qualityTags}" itself; do not write them.` : '');
  const how =
    m.promptStyle === 'tags'
      ? `It is an anime model prompted with Danbooru tags: write the prompt as comma-separated Danbooru tags in English, with spaces instead of underscores and parentheses escaped with a backslash (hatsune miku \\(cosplay\\)), not as sentences. Start with the subject count (1girl, 1boy, ...), then the character and series if any, then appearance, clothing, pose, setting and style (e.g. "1girl, solo, long hair, school uniform, sitting, classroom, window, sunlight, smile").`
      : 'Write the prompt in English when possible, describing subject, style, composition and lighting.';
  const r = m.references;
  const refs = !r ? 'It takes no reference images.' : r.role === 'content' ? `It takes up to ${r.max} reference images to make the image from.` : `It takes up to ${r.max} reference images, whose style it takes (not their content).`;
  return `## Image model\nThe image model generate_image uses. ${how}${limit} ${refs}`;
}

/** model: the image model, when the lists are loaded (its reference images are checked by it) */
export function makeImageTool(run: ImageToolRun, model?: ImageToolModel): Tool<ImageToolInput> {
  const a = args(
    GENERATE_IMAGE,
    {
      prompt: string({ description: 'The image, as the note on the image model says to write it.' }),
      aspect_ratio: optional(oneOf(ASPECTS, { description: 'Optional. Width:height; default 1:1.' })),
      negative_prompt: optional(string({ description: 'Optional. Things the image should not contain.' })),
      path: optional(
        string({
          description:
            'Optional. Where to save it in the working folder, e.g. "assets/hero.png", when a page there will load it; default a name from the time. Without a working folder it is saved at /attachments/, unless the path makes one (/user/<folder>/…).'
        })
      ),
      reference_images: optional(
        array(string(), {
          description:
            'Optional, when the image model takes them (the note on it says): images to make it from, by path (images in the working folder or /attachments/, attached to this conversation or made in it). Sent in this order; the prompt can name them "image 1", "image 2". Only when the user wants an image made from these (change this photo, put this person in that scene).'
        })
      )
    }
  );
  return {
    name: GENERATE_IMAGE,
    get label() {
      return t('tool.label');
    },
    description: "Create an image from a text description with the user's image model and show it to the user. Use it only when the user asks for an image (a picture, an illustration, a photo, a diagram drawn as an image). You cannot see the result, so do not describe it as if you could.",
    parameters: a.schema,
    risk: 'network',
    summarize: (i) => i.prompt,
    prepare(raw) {
      const r = a.parse(raw);
      const prompt = r.prompt.trim();
      if (!prompt) throw new TranslatedError(() => t('tool.noPrompt'));
      const negative = r.negative_prompt?.trim();
      // Resolved when it runs: a file written before it may make the working folder
      const path = r.path?.trim();
      const refs = [...new Set((r.reference_images ?? []).map((x) => x.trim()).filter(Boolean))].slice(0, 16);
      // Refused with what the user can do, by the image model as it is when the call is made
      if (refs.length && model && !model.references) throw new TranslatedError(() => t('tool.noReferences'));
      const max = model?.references?.max;
      if (max !== undefined && refs.length > max) throw new TranslatedError(() => t('tool.tooManyReferences', { max: String(max) }));
      return {
        prompt: prompt.slice(0, 7000),
        ...(r.aspect_ratio ? { aspect_ratio: r.aspect_ratio } : {}),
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

/** Whether chat models can create images: the user turned it on, and the image provider has a key */
const imageToolOn = () => imageSettings.value.value.imageTool && imageReady.value;

// Chat models can create images when the user turned it on. The note names the image model's ways once the model lists
// are loaded (they load now, so the approval card can name it and its price)
registerToolProvider({
  id: 'images',
  label: () => t('settings.title'),
  tools: ({ conv, messageId, history }) => {
    if (!imageToolOn()) return [];
    const rt = runtime.value;
    if (!rt) void loadRuntime().then((m) => m.imageToolModel(conv));
    return [makeImageTool(async (input, signal) => (await loadRuntime()).runImageTool(conv, history, messageId, input, signal), rt?.imageToolModel(conv))];
  },
  note: ({ conv, model }) => {
    const m = model?.capabilities.tools && imageToolOn() ? runtime.value?.imageToolModel(conv) : undefined;
    return m && imageModelNote(m);
  }
});
