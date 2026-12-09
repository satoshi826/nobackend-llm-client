// A text file in the preview: read, edit, download, print (to PDF), use in a chat
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { extOf } from '../../../lib/paths';
import type { TextEntry } from '../../../lib/db/catalog';
import { showToast } from '../../../state/ui';
import { copyText } from '../../../components/clipboard';
import { Markdown } from '../../../components/Markdown';
import { CodeEditor } from '../../../components/code-editor';
import { useDialog } from '../../../components/dialog';
import { PreviewBar } from '../../../components/preview/Preview';
import { Button, Icon, IconButton, Later, Modal, Segmented, Spinner, cx, useInPlace } from '../../../components/ui';
import { SandboxFrame, svgPage } from '../../../components/SandboxFrame';
import { isProblem, type PageLog, type SandboxPage } from '../../../lib/sandbox/client';
import { settings } from '../../../state/settings';
import { parseDelimited } from '../csv';
import { downloadFile, fileList, pageOf, readText, refreshFiles, saveUserText, siteSignature } from '../state';
import { ActionMenu, DeleteFileButton, FileName, FilePlace, UseInChat, WebSource } from './common';
import { FileBodyPlaceholder } from './placeholders';
import { formatNumber } from '../../../lib/i18n';
import { t } from '../messages';

export function FileView({ f }: { f: TextEntry }) {
  // Its text, read with it (records carry no texts). A newer version of the file is shown once it is read: until then
  // the one before stays
  const [text, setText] = useState<string | null>(null);
  // The text edited in place of its view; the keyboard comes back to its button. Whether it was changed, and how to read
  // it (once, to save it)
  const edit = useInPlace<HTMLButtonElement>();
  const [changed, setChanged] = useState(false);
  const draft = useRef<() => string>(() => '');
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    void readText(f.id).then((t) => alive && setText(t));
    return () => {
      alive = false;
    };
  }, [f.id, f.updatedAt]);

  // What needs no text shows at once: its name and where it is; the rest once the text is read (a placeholder if that
  // takes long)
  const title = <FileName f={f} />;
  const place = <FilePlace f={f} />;
  if (text === null)
    return (
      <>
        <PreviewBar title={title} place={place} />
        <Later>
          <FileBodyPlaceholder />
        </Later>
      </>
    );
  const shown = text;
  const ext = extOf(f.path);

  const print = () => {
    const src = body.current;
    if (!src) return;
    // Print a copy of the document alone (the app's own layout clips scrolling content); the code editor draws only the
    // lines in view, so its copy is the whole text
    const root = document.createElement('div');
    root.id = 'print-root';
    const h = document.createElement('h1');
    h.textContent = f.path;
    const copy = src.cloneNode(true) as HTMLElement;
    for (const code of copy.querySelectorAll('.cm-editor')) {
      const pre = document.createElement('pre');
      pre.textContent = shown;
      code.replaceWith(pre);
    }
    root.append(h, copy);
    document.body.append(root);
    const done = () => {
      root.remove();
      removeEventListener('afterprint', done);
    };
    addEventListener('afterprint', done);
    window.print();
  };

  return (
    <>
      <PreviewBar
        title={title}
        place={place}
        actions={
          <>
            {/* The same order for every file: edit, use, download, delete, the rest in the menu */}
            {!edit.open && (
              <Button
                ref={edit.control}
                class="text-sm"
                aria-label={t('file.edit')}
                title={t('file.editTitle')}
                onClick={() => {
                  setChanged(false);
                  edit.show();
                }}
              >
                <Icon name="edit" />
                <span class="hidden sm:inline">{t('file.edit')}</span>
              </Button>
            )}
            <UseInChat files={[f]} />
            <IconButton label={t('download')} onClick={() => void downloadFile(f, shown)}>
              <Icon name="download" />
            </IconButton>
            <DeleteFileButton f={f} />
            <ActionMenu
              actions={[
                { icon: 'copy', label: t('file.copyTitle'), run: () => void copyText(shown, t('file.copied')) },
                { icon: 'printer', label: t('file.print'), run: print }
              ]}
            />
          </>
        }
      />
      <WebSource f={f} />
      {edit.open ? (
        <div class="flex min-h-0 flex-1 flex-col gap-2 p-3">
          <CodeEditor
            class="min-h-0 flex-1"
            text={shown}
            lang={ext}
            label={t('file.content')}
            autoFocus
            onChange={(c, read) => {
              draft.current = read;
              setChanged(c);
            }}
          />
          <div class="flex justify-end gap-2">
            <Button variant="outline" onClick={() => edit.close(true)}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={!changed}
              onClick={async () => {
                await saveUserText(f.id, draft.current());
                edit.close(true);
                showToast(t('file.savedNew'));
              }}
            >
              <Icon name="check" />
              {t('save')}
            </Button>
          </div>
        </div>
      ) : (
        <div class="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 sm:px-3">
          <div ref={body} class="glass rise mx-auto my-3 w-full max-w-3xl rounded-[22px] px-5 py-6 sm:my-4 sm:px-8">
            <FileBody file={f} text={shown} ext={ext} />
          </div>
        </div>
      )}
    </>
  );
}

function FileBody({ file, text, ext }: { file: TextEntry; text: string; ext: string }) {
  if (ext === 'md' || ext === 'markdown') return <Markdown text={text} />;
  if (ext === 'html' || ext === 'htm' || ext === 'svg') return <PageBody file={file} text={text} svg={ext === 'svg'} />;
  if (ext === 'csv' || ext === 'tsv') {
    const { rows, truncated } = parseDelimited(text, ext === 'tsv' ? '\t' : ',');
    if (rows.length > 0 && rows.length <= 1000) {
      const [head, ...rest] = rows;
      return (
        <div class="overflow-x-auto">
          <table class="w-full border-collapse text-sm">
            <thead>
              <tr>
                {head.map((c, i) => (
                  <th key={i} class="border border-line bg-glass px-2 py-1 text-left font-semibold">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rest.map((r, i) => (
                <tr key={i}>
                  {r.map((c, j) => (
                    <td key={j} class="border border-line px-2 py-1 align-top">
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {truncated && <p class="mt-2 text-xs text-muted">{t('file.csvTruncated', { n: formatNumber(1000) })}</p>}
        </div>
      );
    }
  }
  return <CodeEditor text={text} lang={ext} label={t('file.content')} />;
}

/** How each kind of log line is labelled */
const LOG_LABELS: Record<PageLog['level'], () => string> = {
  log: () => 'log',
  info: () => 'info',
  debug: () => 'debug',
  warn: () => 'warn',
  error: () => 'error',
  exception: () => t('file.logException'),
  resource: () => t('file.logResource'),
  csp: () => t('file.logBlocked')
};

/**
 * An HTML or SVG file: shown as a page in the sandbox (its scripts run there), or as its code. The
 * page can start again (reload) and open over the whole window (its own run of the page)
 */
function PageBody({ file, text, svg }: { file: TextEntry; text: string; svg: boolean }) {
  const [view, setView] = useState<'preview' | 'code'>(settings.value.htmlFilePreview ? 'preview' : 'code');
  const [run, setRun] = useState(0);
  const [full, setFull] = useState(false);
  const page = svg ? svgPage(text) : text;
  // The files of its site, for references by relative path, and its localStorage. Loaded again when the site's files
  // or images change, but not when the page itself saved its localStorage (it already has that)
  const [files, setFiles] = useState<SandboxPage | undefined>(undefined);
  useEffect(() => {
    void refreshFiles();
  }, []);
  // Waits for the list, so the page is not shown once before it arrives and again after
  const ready = !!fileList.value;
  const signature = siteSignature(file);
  // The newest record, but loaded again only for another page or site, not for each change of this record
  const latestFile = useRef(file);
  latestFile.current = file;
  useEffect(() => {
    if (svg || !ready) return;
    let alive = true;
    void pageOf(latestFile.current).then((x) => alive && setFiles(x));
    return () => {
      alive = false;
    };
  }, [file.id, file.path, signature, svg, ready]);
  // What the shown page logged and what went wrong on it, for its current render
  const [log, setLog] = useState<{ render: string; entries: PageLog[] }>({ render: '', entries: [] });
  const onLog = (entries: PageLog[], render: string) =>
    setLog((prev) => (prev.render === render ? { render, entries: [...prev.entries, ...entries].slice(-500) } : { render, entries }));
  const [logOpen, setLogOpen] = useState(false);
  const problems = log.entries.filter(isProblem).length;
  return (
    <div class="space-y-2">
      <div class="flex flex-wrap items-center gap-2">
        <Segmented
          label={t('file.viewAs')}
          items={[
            { id: 'preview', label: t('file.preview'), icon: 'eye' },
            { id: 'code', label: t('file.code'), icon: 'code' }
          ]}
          value={view}
          onChange={setView}
        />
        {view === 'preview' && (
          <div class="ml-auto flex items-center gap-0.5">
            {log.entries.length > 0 && (
              <button
                type="button"
                class={cx('flex items-center gap-1 rounded-full px-2 py-1 text-xs tabular-nums hover:bg-glass-strong', problems ? 'text-danger' : 'text-muted hover:text-ink')}
                data-tip={t('file.logTitle')}
                onClick={() => setLogOpen(true)}
              >
                <Icon name={problems ? 'info' : 'code'} class="size-3.5" />
                {problems ? t('file.problems', { n: formatNumber(problems) }) : t('file.logs', { n: formatNumber(log.entries.length) })}
              </button>
            )}
            <IconButton label={t('file.reload')} onClick={() => setRun(run + 1)}>
              <Icon name="refresh" />
            </IconButton>
            <IconButton label={t('file.fillWindow')} onClick={() => setFull(true)}>
              <Icon name="expand" />
            </IconButton>
          </div>
        )}
      </div>
      {view === 'preview' ? (
        svg || files ? (
          <Fill open={full} onClose={() => setFull(false)} onReload={() => setRun(run + 1)}>
            <SandboxFrame key={run} html={page} page={files} title={t('file.preview')} class={full ? 'h-full rounded-none! border-0!' : 'h-[70vh]'} onLog={onLog} />
          </Fill>
        ) : (
          // Shown once its files are here, so it does not render twice
          <div class="grid h-[70vh] place-items-center rounded-xl border border-line">
            <Spinner class="size-5 text-faint" />
          </div>
        )
      ) : (
        <CodeEditor text={text} lang={svg ? 'svg' : 'html'} label={t('file.content')} />
      )}
      {logOpen && (
        <Modal title={t('file.logTitle')} onClose={() => setLogOpen(false)} wide>
          <ul class="max-h-[60vh] space-y-1 overflow-y-auto font-mono text-xs">
            {log.entries.map((l, i) => (
              <li key={i} class={cx('flex gap-2 rounded-md px-2 py-1 break-all whitespace-pre-wrap', isProblem(l) ? 'bg-danger-soft text-danger' : l.level === 'warn' ? 'bg-warn-soft text-warn' : 'text-ink')}>
                <span class="shrink-0 opacity-70">{LOG_LABELS[l.level]()}</span>
                <span class="min-w-0">{l.text}</span>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </div>
  );
}

/**
 * The page in its place, or filling the whole window with its buttons floating over its top right corner. The same
 * frame either way, so a page (a game) goes on from where it was: moving a frame loads it again, so it stays where it
 * is and is raised to the top layer (a popover), which the file panel's glass (backdrop-filter) cannot hold inside it
 */
function Fill({ open, onClose, onReload, children }: { open: boolean; onClose(): void; onReload(): void; children: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null);
  useDialog(ref, { onClose, active: open });
  useLayoutEffect(() => {
    const el = ref.current!;
    if (open) el.showPopover();
    else if (el.matches(':popover-open')) el.hidePopover();
  }, [open]);
  return (
    <div
      ref={ref}
      popover="manual"
      role={open ? 'dialog' : undefined}
      aria-modal={open || undefined}
      aria-label={open ? t('file.preview') : undefined}
      // In its place, none of what the browser gives a popover (fixed, centered, bordered)
      class="static m-0 block h-auto w-full overflow-visible border-0 bg-transparent p-0 open:fixed open:inset-0 open:h-full open:bg-white"
    >
      {open && (
        // First in the layer, so focus starts on a button: keys pressed inside the page's frame never reach the app (Esc)
        <div class="absolute top-[max(0.5rem,env(safe-area-inset-top))] right-2 z-10 flex items-center gap-0.5 rounded-full bg-black/60 p-0.5 text-white backdrop-blur-sm">
          <IconButton class="text-white hover:bg-glass" label={t('file.reload')} onClick={onReload}>
            <Icon name="refresh" />
          </IconButton>
          <IconButton class="text-white hover:bg-glass" label={t('file.closeFill')} onClick={onClose} data-dialog-close data-autofocus>
            <Icon name="x" />
          </IconButton>
        </div>
      )}
      {children}
    </div>
  );
}
