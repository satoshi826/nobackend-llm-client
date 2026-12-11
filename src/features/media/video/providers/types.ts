// Video providers: one adapter per service (Venice, OpenRouter, Gemini), listed by id in models.ts. The video state
// calls them only through this interface. Each turns its API into the same steps: a price before sending, a job that
// is started and then asked about until the video is ready (or, for a provider that answers in one request, the video
// right away).
import type { VideoJob, VideoParams } from '../../records';
import type { ParamList } from '../../../../lib/providers/types';
import { MediaApiError, MODEL_PRIVACIES, type CallContext, type ModelPrivacy, type PrivacyLabel } from '../../api';
import { booleanOf, fieldsOf, finiteOf, isOneOf, isRecord, listOf, recordOf, stringOf, stringsOf } from '../../../../lib/parse';
import { t } from '../messages';

export interface VideoModelInfo {
  providerId: string;
  id: string;
  name: string;
  privacy: ModelPrivacy;
  /** What the model starts from: a prompt, a first frame (an image) with a prompt, or either */
  input: 'text' | 'image' | 'either';
  /** Seconds it can make */
  durations: number[];
  /** Empty when the provider decides */
  resolutions: string[];
  aspects: string[];
  /** Sound: always made, made on request, or never */
  audio: 'always' | 'optional' | 'none';
  /** It takes a last frame after the first, a seed, a negative prompt */
  lastFrame?: boolean;
  seed?: boolean;
  negativePrompt?: boolean;
  /**
   * USD per second of video when the list says: keyed `resolution|audio`, `resolution|silent` or `resolution|`
   * (resolution in lower case, '' for any)
   */
  perSecond?: Record<string, number>;
  offline?: boolean;
}

/** A model as the app stored it (its cached list): undefined when a field it must have is missing or of another type */
export function videoModelInfoOf(v: unknown): VideoModelInfo | undefined {
  const f = fieldsOf(v);
  const providerId = stringOf(f.providerId);
  const id = stringOf(f.id);
  const name = stringOf(f.name);
  if (providerId === undefined || id === undefined || name === undefined || !isOneOf(MODEL_PRIVACIES, f.privacy) || !isOneOf(['text', 'image', 'either'], f.input) || !isOneOf(['always', 'optional', 'none'], f.audio)) return undefined;
  return {
    providerId,
    id,
    name,
    privacy: f.privacy,
    input: f.input,
    durations: listOf(f.durations).flatMap((x) => finiteOf(x) ?? []),
    resolutions: stringsOf(f.resolutions),
    aspects: stringsOf(f.aspects),
    audio: f.audio,
    lastFrame: booleanOf(f.lastFrame),
    seed: booleanOf(f.seed),
    negativePrompt: booleanOf(f.negativePrompt),
    perSecond: isRecord(f.perSecond) ? recordOf(f.perSecond, finiteOf) : undefined,
    offline: booleanOf(f.offline)
  };
}

/** The images a video starts and ends at */
export interface VideoFrames {
  first: Blob | null;
  last?: Blob | null;
}

/** A finished video, and its cost as the provider reported it */
export interface VideoDone {
  video: Blob;
  costUsd?: number;
}

/** Still being made: how far along (0–1) when the provider says */
export interface VideoWaiting {
  progress?: number;
}

export const isDone = (x: VideoDone | VideoWaiting | VideoJob): x is VideoDone => 'video' in x;

export interface VideoProvider {
  /** The parameters its requests can carry, and what the app does with each (docs/principles.md §4) */
  params: ParamList;
  listModels(c: CallContext): Promise<VideoModelInfo[]>;
  /** USD of a request before it is sent; undefined when unknown */
  quote(p: VideoParams, m: VideoModelInfo | undefined, c: CallContext): Promise<number | undefined>;
  /** The quote is the provider's own price for the request (recorded as spend), not an estimate */
  quoteIsPrice?: boolean;
  /** Start a job from the request's frames (its first, and its last where the model takes one); a provider that answers in one request returns the video itself */
  start(p: VideoParams, m: VideoModelInfo | undefined, frames: VideoFrames, c: CallContext): Promise<VideoJob | VideoDone>;
  /** Ask about a job (providers with jobs) */
  check?(job: VideoJob, c: CallContext): Promise<VideoWaiting | VideoDone>;
  /** Seconds between asks */
  pollSeconds?: number;
  privacyLabel(m: VideoModelInfo | undefined): PrivacyLabel;
}

/** USD per second for a resolution and sound, from a model's list (the closest key that exists) */
export function perSecondFor(m: VideoModelInfo | undefined, resolution: string | undefined, audio: boolean): number | undefined {
  const table = m?.perSecond;
  if (!table) return undefined;
  const r = (resolution ?? '').toLowerCase();
  const a = audio ? 'audio' : 'silent';
  for (const k of [`${r}|${a}`, `${r}|`, `|${a}`, '|']) if (table[k] !== undefined) return table[k];
  return undefined;
}

/** A content-policy rejection (the prompt or the first frame), with a model the provider may suggest */
export const policyError = (model?: string) => new MediaApiError({ kind: 'content-policy', status: 422, message: t('err.policy') }, model ? { model } : undefined);
