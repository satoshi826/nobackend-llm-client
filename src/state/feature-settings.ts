// Settings owned by a feature, stored as their own record ('settings:<id>') instead of in the core Settings.
// A feature defines them once at import time; they are loaded at startup right after the core settings.
import { signal, type Signal } from '@preact/signals';
import * as repo from '../lib/db/repo';
import { registerHeldData } from './lifecycle';

export interface FeatureSettings<T extends object> {
  value: Signal<T>;
  save(patch: Partial<T>): Promise<void>;
}

const loaders: (() => Promise<void>)[] = [];

/**
 * parse reads the stored record into the settings, each field that is missing or of another type as its default
 * (parse(undefined): the defaults)
 */
export function defineFeatureSettings<T extends object>(id: string, parse: (v: unknown) => T): FeatureSettings<T> {
  const key = `settings:${id}`;
  const value = signal(parse(undefined));
  loaders.push(async () => {
    value.value = await repo.getSetting(key, parse);
  });
  registerHeldData(() => repo.setSetting(key, value.value));
  return {
    value,
    async save(patch) {
      value.value = { ...value.value, ...patch };
      await repo.setSetting(key, value.value);
    }
  };
}

/** Load the feature settings at startup */
export async function loadFeatureSettings() {
  await Promise.all(loaders.map((load) => load()));
}
