// Settings owned by a feature, stored as their own record ('settings:<id>') instead of in the core Settings.
// A feature defines them once at import time; they are loaded at startup right after the core settings, or, when
// they hold the user's text (sealed), with the data once it can be read.
import { signal, type Signal } from '@preact/signals';
import * as repo from '../lib/db/repo';
import { registerDataLoader, registerHeldData } from './lifecycle';

export interface FeatureSettings<T extends object> {
  value: Signal<T>;
  save(patch: Partial<T>): Promise<void>;
}

const loaders: (() => Promise<void>)[] = [];

export interface FeatureSettingsOptions {
  /**
   * They hold the user's own text (prompts): stored encrypted with a passphrase, and loaded once the data can be read
   * (after unlocking), not at startup
   */
  sealed?: boolean;
}

export function defineFeatureSettings<T extends object>(id: string, defaults: T, { sealed = false }: FeatureSettingsOptions = {}): FeatureSettings<T> {
  const key = `settings:${id}`;
  const value = signal<T>(defaults);
  const read = sealed ? repo.getSealedSetting : repo.getSetting;
  const write = sealed ? repo.setSealedSetting : repo.setSetting;
  if (sealed) repo.sealSettingKey(key);
  const load = async () => {
    const stored = await read<Partial<T> | null>(key, null);
    if (stored) value.value = { ...defaults, ...stored };
  };
  if (sealed) registerDataLoader(load);
  else loaders.push(load);
  registerHeldData(() => write(key, value.value));
  return {
    value,
    async save(patch) {
      value.value = { ...value.value, ...patch };
      await write(key, value.value);
    }
  };
}

/** Load the feature settings read at startup (sealed ones load with the data, state/lifecycle.ts) */
export async function loadFeatureSettings() {
  await Promise.all(loaders.map((load) => load()));
}
