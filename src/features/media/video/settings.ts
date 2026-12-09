// Video mode's last choices (where it starts from).
import { defineFeatureSettings } from '../../../state/feature-settings';

export interface VideoDefaults {
  /** The default model ("provider|model" parts); empty: the first one */
  providerId: string;
  model: string;
  duration: number;
  resolution: string;
  aspectRatio: string;
  audio: boolean;
}
export const videoSettings = defineFeatureSettings('video', { videoDefaults: { providerId: '', model: '', duration: 5, resolution: '720p', aspectRatio: '16:9', audio: true } as VideoDefaults });

export async function setVideoDefaults(patch: Partial<VideoDefaults>) {
  await videoSettings.save({ videoDefaults: { ...videoSettings.value.value.videoDefaults, ...patch } });
}
