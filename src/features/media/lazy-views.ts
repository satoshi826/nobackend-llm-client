// The media feature's views past the first screen are one chunk, loaded the first time one is used, or when the browser
// is idle after startup (components/lazy.tsx preloadLazyComponents), with the chunk they show the work of (lazy.ts)
import { effect, signal } from '@preact/signals';
import type { ComponentType } from 'preact';
import { lazyComponent } from '../../components/lazy';
import { loadRuntime, runtime } from './lazy';

type Views = typeof import('./views');

/** The chunk once loaded */
export const views = signal<Views | undefined>(undefined);

/** Load the chunk (once; a load that failed is tried again the next time) */
export async function loadViews(): Promise<Views> {
  const [m] = await Promise.all([import('./views'), loadRuntime()]);
  return (views.value = m);
}

// A model about to be offered generate_image loads what runs it: the card its call asks on is drawn by the views
effect(() => {
  if (runtime.value) void loadViews().catch(() => {});
});

const nothing = () => null;

/** A component of the chunk, drawn once it is loaded (placeholder: what stands for it past 200 ms) */
export const lazyPart = <P extends object>(pick: (m: Views) => ComponentType<P>, placeholder: ComponentType<P> = nothing) => lazyComponent(() => loadViews().then(pick), { placeholder });
