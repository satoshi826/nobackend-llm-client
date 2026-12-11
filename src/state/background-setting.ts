// The page background's choice as the core settings keep it (state/background.ts shows it), apart so the settings can
// read it without importing what reads the settings
import { finiteOf, isOneOf, isRecord, stringOf } from '../lib/parse';

/** The colour sets of the moving light, in the order they are offered */
export const GLOW_ORDER = ['moonlight', 'aurora', 'ocean', 'dusk', 'ember', 'forest', 'sakura', 'glacier', 'aurum', 'mono'] as const;
export type GlowPreset = (typeof GLOW_ORDER)[number];

const BACKGROUND_KINDS = ['glow', 'solid', 'image'] as const;

export interface BackgroundSetting {
  kind: (typeof BACKGROUND_KINDS)[number];
  preset: GlowPreset;
  /** How fast the light drifts: 1 = normal, 0 = still (0–3) */
  speed: number;
  /** Solid colour */
  color: string;
  /** How much the picture is darkened under the text (0–0.8) */
  dim: number;
}

export const DEFAULT_BACKGROUND: BackgroundSetting = { kind: 'glow', preset: 'moonlight', speed: 1, color: '#0b0d17', dim: 0.45 };

/** The background as stored, each field missing or of another type as its default (undefined: none stored) */
export function backgroundFrom(v: unknown): BackgroundSetting | undefined {
  if (!isRecord(v)) return undefined;
  const d = DEFAULT_BACKGROUND;
  return {
    kind: isOneOf(BACKGROUND_KINDS, v.kind) ? v.kind : d.kind,
    preset: isOneOf(GLOW_ORDER, v.preset) ? v.preset : d.preset,
    speed: finiteOf(v.speed) ?? d.speed,
    color: stringOf(v.color) ?? d.color,
    dim: finiteOf(v.dim) ?? d.dim
  };
}
