// The result of a code block's "run" button: HTML / SVG shown in the sandbox; JavaScript and Python run as the user's
// own run, as a feature shows it (components/extensions.ts: codeOutput)
import { settings } from '../state/settings';
import { codeOutput } from './extensions';
import { type RunPlace } from '../lib/sandbox/shell';
import { SandboxFrame, svgPage } from './SandboxFrame';
import { t } from './messages';

/** What a code block can be run as (the renderer marks its "run" button with one: data-run) */
export const RUN_KINDS = ['html', 'svg', 'js', 'py'] as const;

export function CodeRun({ kind, code, place }: { kind: (typeof RUN_KINDS)[number]; code: string; place: RunPlace }) {
  if (kind === 'js' || kind === 'py') {
    const Output = codeOutput.Component;
    return Output && <Output lang={kind} code={code} place={place} />;
  }
  return (
    <div class="mt-2 space-y-1">
      <SandboxFrame html={kind === 'svg' ? svgPage(code) : code} title={t('run.preview')} class="h-80" />
      <p class="text-xs text-muted">{t(`run.note.${settings.value.sandboxNetwork}`)}</p>
    </div>
  );
}
