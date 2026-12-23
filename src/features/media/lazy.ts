// What runs image and video work (their providers, jobs, the generate_image tool's run) is one chunk, loaded the first
// time one is used, or with its views (lazy-views.ts). What the first screen needs (registration, answers in the
// history) does not wait for it: code that shows something before it loads reads `runtime` (and is run again once it is
// there), code that does something waits for loadRuntime().
import { signal } from '@preact/signals';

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
