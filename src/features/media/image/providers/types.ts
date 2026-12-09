// Image providers: one adapter per service (Venice, OpenRouter, Gemini, OpenAI, NanoGPT, DeepInfra, Together), listed
// by id in models.ts. The image state calls providers only through this interface.
import type { ImageParams, ImageReference } from '../../records';
import type { ParamList } from '../../../../lib/providers/types';
import type { CallContext, PrivacyLabel } from '../../api';
import type { ImageModelInfo } from './common';
import type { ReferenceLimit } from '../fit';

export type { ImageModelInfo };

export interface GeneratedImages {
  images: Blob[];
  blurred?: boolean;
  /** Variants dropped by the provider's content policy */
  violations?: number;
  enhancedPrompt?: string;
  /** Cost the provider reported for this request (recorded as spend, not an estimate) */
  costUsd?: number;
}

/** A reference image as it is sent (fitted to the provider's limit), with its role */
export interface SentReference {
  image: Blob;
  role: ImageReference['role'];
}

export interface ImageProvider {
  /** The parameters its requests can carry, and what the app does with each (docs/principles.md §4) */
  params: ParamList;
  /** Image models (with the key where the connection's list needs one) */
  listModels(c: CallContext): Promise<ImageModelInfo[]>;
  /** Prices fetched separately for one model (OpenRouter); returns the model with pricing filled in */
  loadPricing?(model: ImageModelInfo, c: CallContext): Promise<ImageModelInfo>;
  listStyles?(c: CallContext): Promise<string[]>;
  /** references: p.references as they are sent, in order (only for models that take them) */
  generate(p: ImageParams, model: ImageModelInfo | undefined, c: CallContext, references?: SentReference[]): Promise<GeneratedImages>;
  /** What it takes per reference image, for providers with models that take them */
  referenceLimit?: ReferenceLimit;
  upscale?(source: Blob, scale: 2 | 4, c: CallContext): Promise<Blob>;
  removeBackground?(source: Blob, c: CallContext): Promise<Blob>;
  /** Estimated USD of an upscale or a background removal; undefined when unknown. Generating is priced from the model's sizes */
  editCost?(p: ImageParams): number | undefined;
  privacyLabel(model: ImageModelInfo | undefined): PrivacyLabel;
}
