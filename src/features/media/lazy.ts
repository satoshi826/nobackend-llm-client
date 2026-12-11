// The media feature past the first screen (image and video mode, their providers, jobs, the generate_image tool's
// run, Settings → 画像) is one chunk, loaded the first time one is used, or when the browser is idle after startup
// (components/lazy.tsx preloadLazyComponents). What the first screen needs (registration, answers in the history) does
// not wait for it: code drawn before it loads reads `runtime` (and is drawn again once it is there), code run on a
// press waits for loadRuntime().
import { signal } from '@preact/signals';
import type { ComponentType } from 'preact';
import { lazyComponent } from '../../components/lazy';

type Runtime = typeof import('./runtime');

/** The chunk once loaded */
export const runtime = signal<Runtime | undefined>(undefined);

let loading: Promise<Runtime> | undefined;
/** Load the chunk (once; a load that failed is tried again the next time) */
export function loadRuntime(): Promise<Runtime> {
  return (loading ??= import('./runtime').then(
    (m) => (runtime.value = m),
    (e: unknown) => {
      loading = undefined;
      throw e;
    }
  ));
}

const nothing = () => null;

/** A component of the chunk, drawn once it is loaded (placeholder: what stands for it past 200 ms) */
export const lazyPart = <P extends object>(pick: (m: Runtime) => ComponentType<P>, placeholder: ComponentType<P> = nothing) => lazyComponent(() => loadRuntime().then(pick), { placeholder });
