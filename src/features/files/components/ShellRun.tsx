// Under a bash card: what the line printed, the question about sites not allowed that its code asked for (then the
// answer), and the tasks it started
import type { ToolPart } from '../../../components/extensions';
import { TaskCard, taskState } from '../../../components/chat/TaskCard';
import { VideoFile } from '../../../components/media/Video';
import { Disclosure } from '../../../components/ui';
import { catalogFile } from '../../../lib/db/catalog';
import type { TaskRecord } from '../../../lib/db/schema';
import { filesVersion } from '../../../state/stored';
import { tasksOfCall } from '../../../state/tasks';
import { runningLines } from '../state';
import { parseShellDetails } from '../tools';
import { SitesQuestion } from './Sites';
import { t } from '../messages';

export function ShellRun({ p, live }: { p: ToolPart; live: boolean }) {
  const d = parseShellDetails(p.uiDetails);
  // Shown as its output will be, whose place it holds: each line on one, so that it grows only as lines come
  const printed = live && p.state === 'input-available' && runningLines.value[p.toolCallId]?.printed;
  return (
    <>
      {printed && (
        <div class="fade-in border-t border-line px-3 py-2 text-xs">
          <p class="text-muted">{t('shell.output')}</p>
          <pre class="mt-1 max-h-60 overflow-hidden rounded-lg bg-sunken p-2 font-mono text-ellipsis text-ink">{printed}</pre>
        </div>
      )}
      {!!d?.changed && <p class="border-t border-line px-3 py-2 text-xs break-all text-danger">{t('shell.changed', { paths: d.changed.join(', ') })}</p>}
      {(d?.stdout || d?.stderr) && (
        <Disclosure class="border-t border-line px-3 py-2 text-xs" summary={t('shell.output')} defaultOpen>
          {/* Each scrolls within its own height, reached by the keyboard too */}
          {d.stdout && <pre tabIndex={0} class="mt-1 max-h-60 overflow-auto rounded-lg bg-sunken p-2 font-mono whitespace-pre-wrap text-ink">{d.stdout}</pre>}
          {d.stderr && <pre tabIndex={0} class="mt-1 max-h-60 overflow-auto rounded-lg bg-sunken p-2 font-mono whitespace-pre-wrap text-danger">{d.stderr}</pre>}
        </Disclosure>
      )}
      <SitesQuestion p={p} live={live} />
      {tasksOfCall(p.toolCallId).map((x) => (
        <TaskCard key={x.id} card={x}>
          <RenderEnd x={x} />
        </TaskCard>
      ))}
    </>
  );
}

/** What a video's task came to */
function RenderEnd({ x }: { x: TaskRecord }) {
  // Looked up again after any change of the files
  void filesVersion.value;
  const { how } = taskState(x);
  const r = x.render;
  if (!how || !r) return null;
  if (how === 'done') {
    const f = catalogFile(x.fileId);
    return <VideoFile file={f && { fileId: f.id, width: r.width, height: r.height }} />;
  }
  return (
    <>
      <p>{t(`render.${how}`)}</p>
      {x.call?.ended?.error && <p class="break-words text-danger">{x.call.ended.error.message}</p>}
    </>
  );
}
