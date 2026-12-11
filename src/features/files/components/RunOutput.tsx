// What the user's own run of code shows (a code block's JavaScript or Python, a .js or .py file's Run in the Files
// tab): what it printed, its exit code, the files it changed, and the question about sites not allowed that it asked
// for (allowed, it runs again). Python's run before Python is installed asks to install it first, and only that.
// Closing it stops a run that has not ended
import { useEffect, useState } from 'preact/hooks';
import type { RunPlace } from '../../../components/extensions';
import { SiteAsk } from '../../../components/SiteAsk';
import { Button, Disclosure, Spinner, cx } from '../../../components/ui';
import { sentences, t as tc } from '../../../components/messages';
import { formatBytes, formatNumber } from '../../../lib/i18n';
import { messageOf } from '../../../lib/parse';
import type { SiteAnswer } from '../../../lib/sandbox/client';
import { installedPython, installPython, PYTHON_SIZE } from '../../../lib/sandbox/python';
import { PYODIDE_VERSION } from '../../../../sandbox/shell-protocol';
import { answerSites, sandboxReach } from '../../../state/sandbox-sites';
import { settings } from '../../../state/settings';
import { runAsUser, type UserRun } from '../state';
import { FileChange } from './PlannedChange';
import { t } from '../messages';

/** A word for bash as it is, quoted when it must be */
export const quoted = (s: string) => (/^[\w.][\w./-]*$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`);

/** A code block's code, run as the shell's node -e or python3 -c */
export const CodeBlockOutput = ({ lang, code, place }: { lang: 'js' | 'py'; code: string; place: RunPlace }) => (
  <RunOutput line={`${lang === 'js' ? 'node -e' : 'python3 -c'} ${quoted(code)}`} place={place} class="mt-2" />
);

const unsavedText = (u: NonNullable<UserRun['unsaved']>) => (u.why === 'refused' ? t('run.refused') : t(u.why === 'stopped' ? 'run.stopped' : 'run.failed', { detail: u.detail }));

export function RunOutput({ line, place, class: className }: { line: string; place: RunPlace; class?: string }) {
  // 'install': Python is to be installed first; installing: it is being installed
  const [out, setOut] = useState<UserRun | 'install' | 'installing' | null>(null);
  const [installFailed, setInstallFailed] = useState('');
  /** Made again once Python is installed, to run */
  const [installs, setInstalls] = useState(0);
  // Sites allowed for this run only
  const [once, setOnce] = useState<string[]>([]);
  const network = settings.value.sandboxNetwork;
  const reach = sandboxReach(network, once);
  const reachKey = typeof reach === 'string' ? reach : reach.join(' ');
  const placeKey = 'conv' in place ? `conv ${place.conv}` : `folder ${place.folder}`;
  const [answered, setAnswered] = useState<UserRun | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    setOut(null);
    const run = async (): Promise<UserRun | 'install'> => (line.startsWith('python3 ') && !(await installedPython()) ? 'install' : runAsUser(line, place, reach, stop.signal));
    run().then(
      (r) => !stop.signal.aborted && setOut(r),
      (e: unknown) => !stop.signal.aborted && setOut({ code: 1, stdout: '', stderr: '', changes: [], unsaved: { why: 'failed', detail: messageOf(e) } })
    );
    return () => stop.abort();
    // oxlint-disable-next-line react/exhaustive-deps -- the place and the reach by their text
  }, [line, placeKey, reachKey, installs]);
  const install = () => {
    setOut('installing');
    setInstallFailed('');
    installPython().then(
      () => setInstalls(installs + 1),
      (e: unknown) => (setInstallFailed(messageOf(e)), setOut('install'))
    );
  };
  const answer = (a: SiteAnswer) => {
    if (typeof out === 'string') return;
    setAnswered(out);
    if (a === 'once') setOnce([...once, ...(out?.blocked ?? [])]);
    else void answerSites(a, out?.blocked ?? []);
  };
  if (!out || out === 'installing')
    return (
      <div class={cx('flex items-center gap-2 text-xs text-muted', className)}>
        <Spinner class="size-3" />
        {out ? t('run.installing') : tc('run.running')}
      </div>
    );
  if (out === 'install')
    return (
      <div class={cx('space-y-2 rounded-xl border border-accent bg-accent-soft p-3 text-xs', className)}>
        <p class="text-ink">{t('run.install', { version: PYODIDE_VERSION, size: formatBytes(PYTHON_SIZE) })}</p>
        {installFailed && <p class="text-danger">{t('run.installFailed', { detail: installFailed })}</p>}
        <Button variant="primary" onClick={install}>
          {t('run.installButton')}
        </Button>
      </div>
    );
  return (
    <div class={cx('space-y-2', className)}>
      {out.stdout || out.stderr ? (
        // Scrolls within its own height, reached by the keyboard too
        <div tabIndex={0} role="region" aria-label={t('shell.output')} class="max-h-80 overflow-auto rounded-xl border border-line bg-sunken p-3 font-mono text-[13px]">
          {out.stdout && <div class="whitespace-pre-wrap text-ink">{out.stdout}</div>}
          {out.stderr && <div class="whitespace-pre-wrap text-danger">{out.stderr}</div>}
        </div>
      ) : (
        <p class="text-xs text-muted">{tc('run.noOutput')}</p>
      )}
      {out.code !== 0 && <p class="text-xs text-danger">{t('shell.exit', { code: out.code })}</p>}
      {out.unsaved && <p class="text-xs text-danger">{unsavedText(out.unsaved)}</p>}
      {out.changes.length > 0 && (
        <Disclosure class="text-xs" summary={t('run.changes', { n: formatNumber(out.changes.length) })} defaultOpen>
          <div class="mt-2 space-y-3">
            {out.changes.map((c, i) => (
              <FileChange key={i} c={c} />
            ))}
          </div>
        </Disclosure>
      )}
      {out.blocked && answered !== out && <SiteAsk hosts={out.blocked} onAnswer={answer} class="rounded-xl border border-accent bg-accent-soft" />}
      <p class="text-xs text-muted">{sentences(t(`shell.network.${network}`), t('conv' in place ? 'run.files.conv' : 'run.files.folder'))}</p>
    </div>
  );
}
