// What image and video work stores on the core's conversations and messages. The fields are declared on the core's
// records from here (module augmentation), so the core names none of them; a backup brings them in through backup.ts.

/** An image a request was made from, and what it was used as */
export interface ImageReference {
  fileId: string;
  /** content: what to draw from (sent in this order; a prompt names them by number); style: how to draw it */
  role: 'content' | 'style';
}

/**
 * Settings some models take beyond the shared ones, by what they do (each provider sends them in its own words); a
 * request holds only those the user changed from the model's default
 */
export interface ImageExtras {
  /** Denoising steps */
  steps?: number;
  /** How closely the image follows the prompt (CFG scale, guidance scale) */
  guidance?: number;
  /** The output's quality level, in the provider's words (low, medium, high, ...) */
  quality?: string;
  /** opaque or transparent */
  background?: string;
  /** 0–100: how little a JPEG or WebP is compressed */
  compression?: number;
  /** The model works the prompt over before drawing (Venice's prompt optimization, NanoGPT's prompt expansion) */
  promptRewrite?: boolean;
  /** How strictly the provider filters what it makes (OpenAI: auto, low) */
  moderation?: string;
}

/** What an image request asks for (saved on the user message so it can be regenerated) */
export interface ImageParams {
  op: 'generate' | 'upscale' | 'remove-bg';
  providerId: string;
  /** Image model (generate) */
  model: string;
  prompt: string;
  /** Quality tags added to the prompt when it is sent (the model family's recommended ones, when the user keeps them on) */
  qualityTags?: { text: string; at: 'start' | 'end' };
  negativePrompt?: string;
  /** The model's size (ImageSize.id); requests saved before it have only the aspect ratio and resolution */
  size?: string;
  /** The size's aspect ratio and tier, kept with it for the providers that send them and for display */
  aspectRatio?: string;
  resolution?: string;
  variants: number;
  style?: string;
  /** Fixed seed; undefined means random */
  seed?: number;
  enhancePrompt?: boolean;
  safeMode: boolean;
  format: 'webp' | 'png' | 'jpeg';
  /** Source image (upscale / remove-bg): a stored file */
  sourceFileId?: string;
  scale?: 2 | 4;
  /** Images a generation is made from (left out when none) */
  references?: ImageReference[];
  /** 0–1: how far the result may move from the content references, for models that take it */
  strength?: number;
  /** 0.1–1: how strongly the style references apply, for models that take it */
  styleStrength?: number;
  /** The model's own settings the user changed (left out when none) */
  extra?: ImageExtras;
}

/** What came back for an image request (saved on the assistant message) */
export interface ImageResult {
  params: ImageParams;
  /** Seed actually used (when the request fixed one) */
  seed?: number;
  blurred?: boolean;
  /** Variants dropped by the provider's content policy */
  violations?: number;
  enhancedPrompt?: string;
  /** Alternatives the provider suggested after a content-policy rejection */
  suggestion?: { prompt?: string; model?: string };
  /** USD: as the provider reported it, else estimated from the model's prices */
  costUsd?: number;
  costEstimated?: boolean;
}

/** What a video request asks for (saved on the user message so it can be made again) */
export interface VideoParams {
  providerId: string;
  model: string;
  prompt: string;
  /** Seconds */
  duration: number;
  resolution?: string;
  aspectRatio?: string;
  /** With sound (models that make it on request) */
  audio?: boolean;
  /** The first frame: a stored image file */
  startFileId?: string;
  /** The last frame, after a first one: a stored image file (models that take one) */
  endFileId?: string;
  /** Models that take one */
  seed?: number;
  /** What the video should not show (models that take it) */
  negativePrompt?: string;
}

/** A video job at the provider, kept while it runs so waiting can go on after a reload */
export interface VideoJob {
  id: string;
  /** A one-time keyless download address some providers hand out when the job is queued (Venice) */
  downloadUrl?: string;
}

/** What came back for a video request (saved on the assistant message; the video itself is a file part) */
export interface VideoResult {
  params: VideoParams;
  job?: VideoJob;
  /** USD: as the provider reported it, else the estimate shown before sending */
  costUsd?: number;
  costEstimated?: boolean;
  /** A model the provider suggested after a content-policy rejection */
  suggestedModel?: string;
}

declare module '../../lib/db/schema' {
  interface Conversation {
    /** Image mode: messages sent from the input box are image prompts */
    imageMode?: boolean;
    /** Image model chosen for this conversation in image mode ("provider|model"; none = the default) */
    imageModel?: string;
    /** Video mode: messages sent from the input box are video prompts (turning it on turns image mode off, and back) */
    videoMode?: boolean;
    /** Video model chosen for this conversation in video mode ("provider|model"; none = the default) */
    videoModel?: string;
  }

  interface MessageRecord {
    /** Video request (user message) */
    videoRequest?: VideoParams;
    /** Video result (assistant message) */
    video?: VideoResult;
    /** Image request (user message) */
    imageRequest?: ImageParams;
    /** Image result (assistant message); the images themselves are file parts pointing at stored files */
    image?: ImageResult;
  }
}
