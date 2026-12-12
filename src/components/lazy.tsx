// Code splitting for screens that are not on the first screen (settings, model picker, file manager, ...).
// lazyComponent(() => import('./X').then((m) => m.X), { placeholder }) returns a component that loads its code the
// first time it renders. Extension points and the app shell hold these like any other component.
//
// - While loading: nothing for the first PLACEHOLDER_MS (cached chunks arrive sooner), then the screen's placeholder,
//   shaped like the screen (docs/design-system.md "Feedback"). An overlay's placeholder brings its own backdrop.
// - If loading fails (offline before the chunk was cached, or the app was updated and the old file is gone):
//   a message with a reload button (browsers remember a failed import() of a URL, so only a reload helps).
// - preloadLazyComponents(): loads every registered chunk when the browser is idle after startup,
//   so opening a screen later does not wait for the network.
import { h, type ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Button, Icon, Later, cx } from './ui';
import { t } from './messages';

type Loader<P> = () => Promise<ComponentType<P>>;
const starts: (() => Promise<unknown>)[] = [];

/**
 * placeholder: what shows while the code loads, past PLACEHOLDER_MS, given the same props. overlay: the screen covers
 * the page (a dialog); onDismiss: closes it, offered when it could not load
 */
export function lazyComponent<P extends object>(load: Loader<P>, opts: { placeholder: ComponentType<P>; overlay?: boolean; onDismiss?: () => void }): ComponentType<P> {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;
  const start = () =>
    (pending ??= load().then(
      (c) => (loaded = c),
      (e: unknown) => {
        pending = null;
        throw e;
      }
    ));
  starts.push(start);

  function Lazy(props: P) {
    const [, setTick] = useState(0);
    const [failed, setFailed] = useState(false);
    // Whether this showed the loading state when it was drawn: the code may arrive (preloaded) between that and the
    // effect, which runs after the next paint, and must draw it then
    const waiting = !loaded;
    useEffect(() => {
      if (!waiting) return;
      let alive = true;
      start().then(
        () => alive && setTick((n) => n + 1),
        (e: unknown) => {
          console.warn('Could not load a part of the app', e);
          if (alive) setFailed(true);
        }
      );
      return () => {
        alive = false;
      };
    }, [waiting]);
    if (loaded) return h(loaded, props);
    if (failed) return <LoadFailed overlay={opts.overlay} onDismiss={opts.onDismiss} />;
    return <Later>{h(opts.placeholder, props)}</Later>;
  }
  return Lazy;
}

/** Loads every lazy chunk in the background (call once the first screen is up) */
export function preloadLazyComponents() {
  const run = () => starts.forEach((s) => s().catch(() => {}));
  if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 5000 });
  else setTimeout(run, 2000);
}

function LoadFailed({ overlay, onDismiss }: { overlay?: boolean; onDismiss?: () => void }) {
  return (
    <div class={cx('grid place-items-center p-4', overlay ? 'backdrop fixed inset-0 z-40' : 'min-h-24 flex-1')}>
      <div role="alert" class={cx('max-w-sm rounded-2xl p-4 text-sm', overlay ? 'panel' : 'border border-line bg-glass')}>
        <p class="flex items-start gap-2 text-ink">
          <Icon name="refresh" class="mt-0.5 size-4 shrink-0 text-muted" />
          {t('lazy.failed')}
        </p>
        <div class="mt-3 flex justify-end gap-2">
          {onDismiss && <Button onClick={onDismiss}>{t('lazy.close')}</Button>}
          <Button variant="primary" onClick={() => location.reload()}>
            <Icon name="refresh" />
            {t('lazy.reload')}
          </Button>
        </div>
      </div>
    </div>
  );
}
