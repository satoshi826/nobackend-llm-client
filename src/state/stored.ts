// Bumped when stored files change, wherever the change came from; lists that show them reload on it. Changes are
// gathered for a frame and announced once: saving many files one after another (a model, an upload) reloads the
// lists once a frame, not once a file
import { effect, signal } from '@preact/signals';
import { onFilesChange } from '../lib/db/changes';

export const filesVersion = signal(0);

let pending = false;
const nextFrame = (f: () => void) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(f) : setTimeout(f, 16));

onFilesChange(() => {
  if (pending) return;
  pending = true;
  nextFrame(() => {
    pending = false;
    filesVersion.value++;
  });
});

/**
 * A list that `read` reads of the stored files and shows: read when the function returned is first called, and again as
 * files change from then on, a change made during a read too. One read at a time, however slow, and one more for all
 * that came meanwhile: the list follows a long write as fast as it can be read. A call resolves once a read begun
 * after it is shown
 */
export function followFiles(read: () => Promise<void>): () => Promise<void> {
  let asked = false;
  let going: Promise<void> | undefined;
  let next: Promise<void> | undefined;
  const run = () => (going = read().finally(() => (going = undefined)));
  const after = (one: Promise<void>) =>
    one.catch(() => {}).then(() => {
      next = undefined;
      return run();
    });
  const refresh = () => {
    asked = true;
    return next ?? (going ? (next = after(going)) : run());
  };
  effect(() => {
    void filesVersion.value;
    if (asked) void refresh();
  });
  return refresh;
}
