// Video mode's last choices (where it starts from).
import { defineFeatureSettings } from '../../../state/feature-settings';
import { booleanOf, fieldsOf, finiteOf, stringOf } from '../../../lib/parse';

export interface VideoDefaults {
  /** The default model ("provider|model" parts); empty: the first one */
  providerId: string;
  model: string;
  duration: number;
  resolution: string;
  aspectRatio: string;
  audio: boolean;
}
const DEFAULTS: VideoDefaults = { providerId: '', model: '', duration: 5, resolution: '720p', aspectRatio: '16:9', audio: true };

/** The last choices as stored, each missing or of another type as its default */
function videoDefaultsOf(v: unknown): VideoDefaults {
  const f = fieldsOf(v);
  return {
    providerId: stringOf(f.providerId) ?? DEFAULTS.providerId,
    model: stringOf(f.model) ?? DEFAULTS.model,
    duration: finiteOf(f.duration) ?? DEFAULTS.duration,
    resolution: stringOf(f.resolution) ?? DEFAULTS.resolution,
    aspectRatio: stringOf(f.aspectRatio) ?? DEFAULTS.aspectRatio,
    audio: booleanOf(f.audio) ?? DEFAULTS.audio
  };
}

export const videoSettings = defineFeatureSettings('video', (v) => ({ videoDefaults: videoDefaultsOf(fieldsOf(v).videoDefaults) }));

export async function setVideoDefaults(patch: Partial<VideoDefaults>) {
  await videoSettings.save({ videoDefaults: { ...videoSettings.value.value.videoDefaults, ...patch } });
}
