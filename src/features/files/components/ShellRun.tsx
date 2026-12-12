// Under a bash card: what the line printed, and the question about sites not allowed that its code asked for (then the
// answer)
import type { ToolPart } from '../../../components/extensions';
import { Disclosure } from '../../../components/ui';
import { parseShellDetails } from '../tools';
import { SitesQuestion } from './Sites';
import { t } from '../messages';

export function ShellRun({ p, live }: { p: ToolPart; live: boolean }) {
  const d = parseShellDetails(p.uiDetails);
  return (
    <>
      {(d?.stdout || d?.stderr) && (
        <Disclosure class="border-t border-line px-3 py-2 text-xs" summary={t('shell.output')} defaultOpen>
          {/* Each scrolls within its own height, reached by the keyboard too */}
          {d.stdout && <pre tabIndex={0} class="mt-1 max-h-60 overflow-auto rounded-lg bg-sunken p-2 font-mono whitespace-pre-wrap text-ink">{d.stdout}</pre>}
          {d.stderr && <pre tabIndex={0} class="mt-1 max-h-60 overflow-auto rounded-lg bg-sunken p-2 font-mono whitespace-pre-wrap text-danger">{d.stderr}</pre>}
        </Disclosure>
      )}
      <SitesQuestion p={p} live={live} />
    </>
  );
}
