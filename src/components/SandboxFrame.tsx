// HTML shown in the sandbox (sandbox/sandbox.html): its scripts run there, with no origin of its own, reaching what the
// network chosen in Settings → Running code reaches (the page is loaded again when it changes). With allowed sites
// only, a site it asks for that is not on the list is asked about over the page: allowed, the page loads again.
// A page that stops answering (an endless loop) is removed, so it cannot keep a CPU busy.
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { renderInFrame, SANDBOX_FLAGS, sandboxUrl, type PageLog, type SandboxPage, type SandboxReach, type SiteAnswer } from '../lib/sandbox/client';
import { answerSites, sandboxReach } from '../state/sandbox-sites';
import { SiteAsk } from './SiteAsk';
import { Button, Icon, cx } from './ui';
import { t } from './messages';

/** An SVG as a page that centers it on white */
export const svgPage = (svg: string) =>
  `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#fff}body{display:grid;place-items:center}svg{max-width:100%;max-height:100vh}</style>${svg}`;

// A number for each page object, so the render key changes with the page without reading its files
const pageIds = new WeakMap<SandboxPage, number>();
let lastPageId = 0;
function pageId(page: SandboxPage): number {
  const id = pageIds.get(page) ?? ++lastPageId;
  pageIds.set(page, id);
  return id;
}

/**
 * page: the project files the html may use; a new object renders again, so keep the same one while the files stay.
 * onLog: the page's console output and errors as they come, with the render they belong to (each render starts with
 * an empty call, so what an earlier one logged can be dropped). reach: what it reaches whatever the setting says (a
 * 3D model's view: nothing). class: the frame's size and edge
 */
export function SandboxFrame({
  html,
  page,
  title,
  reach: fixed,
  class: className,
  onLog
}: {
  html: string;
  page?: SandboxPage;
  title: string;
  reach?: SandboxReach;
  class?: string;
  onLog?(logs: PageLog[], render: string): void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const log = useRef(onLog);
  log.current = onLog;
  const [round, setRound] = useState(0);
  // Sites allowed for this showing only
  const [once, setOnce] = useState<string[]>([]);
  const reach = fixed ?? sandboxReach(undefined, once);
  // Which render got stuck: new html, a new page, another reach or "show again" starts a fresh one
  const key = `${round}:${typeof reach === 'string' ? reach : reach.join(' ')}:${page ? pageId(page) : 0}:${html}`;
  const [stuckKey, setStuckKey] = useState<string | null>(null);
  const stuck = stuckKey === key;
  // Sites the render asked for that are not allowed, until answered
  const [blocked, setBlocked] = useState<{ key: string; hosts: string[] }>({ key: '', hosts: [] });
  // The frame reloads for each render (the page replaces itself with what it is given)
  useLayoutEffect(() => {
    if (!ref.current || stuck) return;
    log.current?.([], key);
    return renderInFrame(ref.current, html, () => setStuckKey(key), {
      page,
      reach,
      onLog: (logs) => log.current?.(logs, key),
      onBlocked: (host) => setBlocked((b) => (b.key !== key ? { key, hosts: [host] } : b.hosts.includes(host) ? b : { key, hosts: [...b.hosts, host] }))
    });
    // oxlint-disable-next-line react/exhaustive-deps -- reach by its text, in key
  }, [html, page, key, stuck]);
  const asking = blocked.key === key ? blocked.hosts : [];
  const answer = (a: SiteAnswer) => {
    setBlocked({ key: '', hosts: [] });
    if (a === 'once') setOnce([...once, ...asking]);
    else void answerSites(a, asking);
  };
  if (stuck)
    return (
      <div class={cx('flex flex-col items-center justify-center gap-2 rounded-xl border border-line bg-sunken p-4 text-center text-xs text-muted', className)}>
        <p>{t('run.stuck')}</p>
        <Button class="text-xs" variant="outline" onClick={() => setRound(round + 1)}>
          <Icon name="refresh" class="size-3.5" />
          {t('run.again')}
        </Button>
      </div>
    );
  // The question floats over the page's foot, so the frame keeps its size
  return (
    <div class={cx('relative overflow-hidden rounded-xl border border-line bg-white', className)}>
      <iframe key={key} ref={ref} sandbox={SANDBOX_FLAGS} src={sandboxUrl(reach)} title={title} referrerpolicy="no-referrer" class="block size-full" />
      {asking.length > 0 && <SiteAsk hosts={asking} onAnswer={answer} class="panel absolute inset-x-2 bottom-2 rounded-xl text-ink" />}
    </div>
  );
}
