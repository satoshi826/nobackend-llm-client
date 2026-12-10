// The result of a code block's "run" button: HTML / SVG shown in the sandbox, JavaScript run there (console output).
// A site the JavaScript asked for that is not allowed is asked about under its output: allowed, it runs again
import { useEffect, useState } from 'preact/hooks';
import { runJavaScript, runText, type RunResult, type SiteAnswer } from '../lib/sandbox/client';
import { answerSites, sandboxReach } from '../state/sandbox-sites';
import { settings } from '../state/settings';
import { SandboxFrame, svgPage } from './SandboxFrame';
import { SiteAsk } from './SiteAsk';
import { Spinner } from './ui';
import { t } from './messages';

/** What a code block can be run as (the renderer marks its "run" button with one: data-run) */
export const RUN_KINDS = ['html', 'svg', 'js'] as const;

export function CodeRun({ kind, code }: { kind: (typeof RUN_KINDS)[number]; code: string }) {
  const [out, setOut] = useState<RunResult | null>(null);
  // Sites allowed for this run only
  const [once, setOnce] = useState<string[]>([]);
  const network = settings.value.sandboxNetwork;
  const reach = sandboxReach(network, once);
  const reachKey = typeof reach === 'string' ? reach : reach.join(' ');
  const [answered, setAnswered] = useState<RunResult | null>(null);
  useEffect(() => {
    if (kind !== 'js') return;
    void runJavaScript(code, { reach }).then(setOut);
    // oxlint-disable-next-line react/exhaustive-deps -- reach by its text
  }, [kind, code, reachKey]);
  const answer = (a: SiteAnswer) => {
    setAnswered(out);
    if (a === 'once') setOnce([...once, ...(out?.blocked ?? [])]);
    else void answerSites(a, out?.blocked ?? []);
  };
  return (
    <div class="mt-2 space-y-1">
      {kind === 'js' ? (
        out ? (
          <>
            <pre class={`m-0 max-h-80 overflow-auto rounded-xl border border-line bg-sunken p-3 font-mono text-[13px] whitespace-pre-wrap ${out.error ? 'text-danger' : 'text-ink'}`}>{runText(out) || t('run.noOutput')}</pre>
            {out.blocked && answered !== out && <SiteAsk hosts={out.blocked} onAnswer={answer} class="rounded-xl border border-accent bg-accent-soft" />}
          </>
        ) : (
          <div class="flex items-center gap-2 text-xs text-muted">
            <Spinner class="size-3" />
            {t('run.running')}
          </div>
        )
      ) : (
        <SandboxFrame html={kind === 'svg' ? svgPage(code) : code} title={t('run.preview')} class="h-80" />
      )}
      <p class="text-xs text-muted">{t(`run.note.${network}`)}</p>
    </div>
  );
}
