// A text file in the preview: its code, always editable, and for a kind that can be shown (Markdown, a page, an SVG, a
// table) that view of it too, chosen in the strip over the body, which holds the tools of what is shown. A change not
// saved shows in the view as well and stays when the file changes meanwhile; Save (in the bar, or ⌘S / Ctrl+S) keeps
// it, the menu drops it (as a change that can be undone), and leaving the file asks first (components/preview/unsaved.ts).
// A .js or .py file in a folder has Run (with "Run" on code blocks on): it is saved, then run there by the shell's node
// or python3, its result in a panel under the code. Also: use in a chat, download, delete, copy, print (to PDF)
import type { ComponentChildren, RefObject } from 'preact';
import { createPortal } from 'preact/compat';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { baseName, extOf, folderOf } from '../../../lib/paths';
import { folderAt, type TextEntry } from '../../../lib/db/catalog';
import { showToast } from '../../../state/toast';
import { copyText } from '../../../components/clipboard';
import { Markdown } from '../../../components/Markdown';
import { CodeEditor, type CodeEditorControl } from '../../../components/code-editor';
import { useDialog } from '../../../components/dialog';
import { PreviewBar } from '../../../components/preview/Preview';
import { useUnsaved } from '../../../components/preview/unsaved';
import { Button, Icon, IconButton, Later, Modal, Segmented, Spinner, cx } from '../../../components/ui';
import { SandboxFrame, svgPage } from '../../../components/SandboxFrame';
import { isProblem, type PageLog, type SandboxPage } from '../../../lib/sandbox/client';
import { settings } from '../../../state/settings';
import { parseDelimited } from '../csv';
import { downloadFile, pageOf, saveUserText, siteSignature } from '../state';
import { readText } from '../../../lib/db/files';
import { ActionMenu, BodyStrip, DeleteFileButton, FileName, FilePlace, UseInChat, WebSource } from './common';
import { FileBodyPlaceholder } from './placeholders';
import { firstShown, viewOf, type TextView } from './views';
import { quoted, RunOutput } from './RunOutput';
import { formatNumber } from '../../../lib/i18n';
import { t } from '../messages';

/** The command that runs a file of each extension that can be run */
const RUNS: Record<string, string> = { js: 'node', mjs: 'node', cjs: 'node', py: 'python3' };

/** A file's folder in the Files tab (null: the top) */
const folderOfFile = (f: TextEntry) => folderAt(folderOf(f.path))?.id ?? null;

/** The keys that save, as the tooltip of Save names them */
const SAVE_KEYS = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘S' : 'Ctrl+S';

export function FileView({ f }: { f: TextEntry }) {
  // Its saved text, read with it (records carry no texts). A newer version of the file is shown once it is read: until
  // then the one before stays
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void readText(f.id).then((t) => alive && setText(t));
    return () => {
      alive = false;
    };
  }, [f.id, f.updatedAt]);
  // What needs no text shows at once: its name and where it is; the rest once the text is read (a placeholder if that
  // takes long)
  if (text === null)
    return (
      <>
        <PreviewBar title={<FileName f={f} />} place={<FilePlace f={f} />} />
        <Later>
          <FileBodyPlaceholder />
        </Later>
      </>
    );
  return <TextFile f={f} saved={text} />;
}

function TextFile({ f, saved }: { f: TextEntry; saved: string }) {
  const ext = extOf(f.path);
  const view = viewOf(ext, saved);
  const [chosen, setChosen] = useState(() => firstShown(view, settings.peek().htmlFilePreview));
  const shown = view ? chosen : 'code';
  // The editor is made the first time the code shows, and kept (hidden under the view) from then on, so its changes,
  // their undo history, the cursor and the scroll stay as the two are switched
  const editorMade = useRef(false);
  if (shown === 'code') editorMade.current = true;
  const editor = useRef<CodeEditorControl | null>(null);
  // Whether the text differs from the saved one, and how to read it
  const [changed, setChanged] = useState(false);
  const read = useRef(() => saved);
  // The text the view shows while it differs from the saved one: taken as the view is chosen
  const [draft, setDraft] = useState<string | null>(null);
  const current = () => (changed ? read.current() : saved);
  // The saved text changed (a model wrote it) while it was being edited: the changes stay, and a toast says so
  const before = useRef(saved);
  const savedHere = useRef<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const viewBox = useRef<HTMLDivElement>(null);
  // Run, for a file in a folder: its command line, and which run its panel shows (0: none)
  const runs = RUNS[ext];
  const command = runs && folderOf(f.path) && settings.value.codeRunButtons ? `${runs} ${quoted(baseName(f.path))}` : undefined;
  const [run, setRun] = useState(0);

  useUnsaved(() => changed);
  useEffect(() => {
    if (before.current === saved) return;
    before.current = saved;
    if (changed && saved !== savedHere.current) showToast(t('file.savedMeanwhile'));
    // oxlint-disable-next-line react/exhaustive-deps -- only as the saved text changes, with whether it was edited then
  }, [saved]);

  // Once at a time (the keys may be pressed again before it is drawn as busy)
  const busy = useRef(false);
  const save = async () => {
    if (!changed || busy.current) return;
    const text = read.current();
    savedHere.current = text;
    busy.current = true;
    setSaving(true);
    try {
      await saveUserText(f.id, text);
      showToast(t('file.savedNew'));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  const saveNow = useRef(save);
  saveNow.current = save;
  // ⌘S / Ctrl+S saves while the file is shown, and never asks the browser to save the page
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 's' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      e.preventDefault();
      void saveNow.current();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  const runFile = async () => {
    if (changed) await save();
    setRun(run + 1);
  };

  const choose = (to: 'view' | 'code') => {
    if (to === 'view') setDraft(changed ? read.current() : null);
    setChosen(to);
  };

  const print = () => {
    // A copy of what is shown, alone (the app's own layout clips scrolling content): the view as it is drawn, or the
    // whole text (the editor draws only the lines in view)
    const root = document.createElement('div');
    root.id = 'print-root';
    const h = document.createElement('h1');
    h.textContent = f.path;
    root.append(h);
    if (shown === 'view' && viewBox.current) root.append(viewBox.current.cloneNode(true));
    else {
      const pre = document.createElement('pre');
      pre.textContent = current();
      root.append(pre);
    }
    document.body.append(root);
    const done = () => {
      root.remove();
      removeEventListener('afterprint', done);
    };
    addEventListener('afterprint', done);
    window.print();
  };

  const viewText = changed && draft !== null ? draft : saved;
  return (
    <>
      <PreviewBar
        title={<FileName f={f} />}
        place={<FilePlace f={f} />}
        actions={
          <>
            {/* The same order for every file: save (while there is something to save), use, download, delete, the rest in the menu */}
            {changed && (
              <Button variant="primary" class="py-1.5! text-sm" aria-label={t('save')} title={t('file.saveTitle', { keys: SAVE_KEYS })} onClick={() => void save()}>
                {saving ? <Spinner class="size-4" /> : <Icon name="check" />}
                {/* On a phone the icon alone, so the file's name keeps its room */}
                <span class="hidden sm:inline">{t('save')}</span>
              </Button>
            )}
            <UseInChat files={[f]} />
            <IconButton label={t('download')} onClick={() => void downloadFile(f, saved)}>
              <Icon name="download" />
            </IconButton>
            <DeleteFileButton f={f} />
            <ActionMenu
              actions={[
                { icon: 'copy', label: t('file.copyTitle'), run: () => void copyText(current(), t('file.copied')) },
                { icon: 'printer', label: t('file.print'), run: print },
                ...(changed ? [{ icon: 'history' as const, label: t('file.discard'), run: () => editor.current?.revert() }] : [])
              ]}
            />
          </>
        }
      />
      <WebSource f={f} />
      <BodyStrip tools={setTools}>
        {view && (
          <Segmented
            label={t('file.viewAs')}
            items={[
              { id: 'view', label: t('file.view'), icon: 'eye' },
              { id: 'code', label: t('file.code'), icon: 'code' }
            ]}
            value={shown}
            onChange={choose}
          />
        )}
        {command && (
          <Button variant="outline" class="py-1 text-sm" title={t('run.fileTip', { command })} onClick={() => void runFile()}>
            <Icon name="play" />
            {t('run.button')}
          </Button>
        )}
      </BodyStrip>
      <div class="relative min-h-0 flex-1">
        {view && shown === 'view' && (
          <ViewOf key="view" view={view} f={f} text={viewText} ext={ext} tools={tools} box={viewBox} />
        )}
        {editorMade.current && (
          <div key="code" class={cx('absolute inset-0 px-2 pb-2 sm:px-3 sm:pb-3', shown !== 'code' && 'invisible')} inert={shown !== 'code'}>
            <CodeEditor
              class="h-full"
              text={saved}
              lang={ext}
              label={t('file.content')}
              tools={shown === 'code' ? tools : null}
              control={editor}
              onChange={(c, r) => {
                read.current = r;
                setChanged(c);
              }}
            />
          </div>
        )}
      </div>
      {command && run > 0 && (
        <section aria-label={t('run.result')} class="max-h-[45%] shrink-0 overflow-y-auto border-t border-line px-3 py-2 sm:px-4">
          <div class="mb-2 flex items-center gap-2">
            <h2 class="min-w-0 flex-1 truncate text-xs text-muted">
              {t('run.result')} <span class="font-mono">{command}</span>
            </h2>
            <IconButton label={t('run.close')} onClick={() => setRun(0)}>
              <Icon name="x" />
            </IconButton>
          </div>
          <RunOutput key={run} line={command} place={{ folder: folderOfFile(f) }} />
        </section>
      )}
    </>
  );
}

/** The view of a text: Markdown and its reading width, a page or a table filling the body */
function ViewOf({ view, f, text, ext, tools, box }: { view: TextView; f: TextEntry; text: string; ext: string; tools: HTMLElement | null; box: RefObject<HTMLDivElement | null> }) {
  if (view === 'markdown')
    return (
      <div tabIndex={0} class="scroll-thin absolute inset-0 overflow-y-auto px-2 focus-visible:-outline-offset-2 sm:px-3">
        <div ref={box} class="glass rise mx-auto mb-3 w-full max-w-3xl rounded-[22px] px-5 py-6 sm:mb-4 sm:px-8">
          <Markdown text={text} place={{ folder: folderOfFile(f) }} />
        </div>
      </div>
    );
  if (view === 'table')
    return (
      <div tabIndex={0} class="scroll-thin absolute inset-0 overflow-auto px-2 focus-visible:-outline-offset-2 pb-2 sm:px-3 sm:pb-3">
        <div ref={box}>
          <Table text={text} tsv={ext === 'tsv'} />
        </div>
      </div>
    );
  return (
    <div ref={box} class="absolute inset-0 px-2 pb-2 sm:px-3 sm:pb-3">
      <PageView file={f} text={text} svg={view === 'svg'} tools={tools} />
    </div>
  );
}

function Table({ text, tsv }: { text: string; tsv: boolean }) {
  const { rows, truncated } = useMemo(() => parseDelimited(text, tsv ? '\t' : ','), [text, tsv]);
  const [head, ...rest] = rows;
  if (!head) return null;
  return (
    <>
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
    </>
  );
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
 * An HTML or SVG text shown as a page in the sandbox (its scripts run there), filling the body. Its tools: what it
 * logged, start again (reload), and open over the whole window (its own run of the page)
 */
function PageView({ file, text, svg, tools }: { file: TextEntry; text: string; svg: boolean; tools: HTMLElement | null }) {
  const [run, setRun] = useState(0);
  const [full, setFull] = useState(false);
  const page = svg ? svgPage(text) : text;
  // The files of its site, for references by relative path, and its localStorage. Loaded again when the site's files
  // or images change, but not when the page itself saved its localStorage (it already has that)
  const [files, setFiles] = useState<SandboxPage | undefined>(undefined);
  const signature = siteSignature(file);
  // The newest record, but loaded again only for another page or site, not for each change of this record
  const latestFile = useRef(file);
  latestFile.current = file;
  useEffect(() => {
    if (svg) return;
    let alive = true;
    void pageOf(latestFile.current).then((x) => alive && setFiles(x));
    return () => {
      alive = false;
    };
  }, [file.id, file.path, signature, svg]);
  // What the shown page logged and what went wrong on it, for its current render
  const [log, setLog] = useState<{ render: string; entries: PageLog[] }>({ render: '', entries: [] });
  const onLog = (entries: PageLog[], render: string) =>
    setLog((prev) => (prev.render === render ? { render, entries: [...prev.entries, ...entries].slice(-500) } : { render, entries }));
  const [logOpen, setLogOpen] = useState(false);
  const problems = log.entries.filter(isProblem).length;
  return (
    <>
      {tools &&
        createPortal(
          <>
            {log.entries.length > 0 && (
              <button
                type="button"
                class={cx('flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-xs tabular-nums hover:bg-glass-strong', problems ? 'text-danger' : 'text-muted hover:text-ink')}
                data-tip={t('file.logTitle')}
                onClick={() => setLogOpen(true)}
              >
                <Icon name={problems ? 'info' : 'code'} class="size-3.5" />
                {problems ? t('file.problems', { n: formatNumber(problems) }) : t('file.logs', { n: formatNumber(log.entries.length) })}
              </button>
            )}
            <IconButton class="shrink-0" label={t('file.reload')} onClick={() => setRun(run + 1)}>
              <Icon name="refresh" />
            </IconButton>
            <IconButton class="shrink-0" label={t('file.fillWindow')} onClick={() => setFull(true)}>
              <Icon name="expand" />
            </IconButton>
          </>,
          tools
        )}
      {svg || files ? (
        <Fill open={full} onClose={() => setFull(false)} onReload={() => setRun(run + 1)}>
          <SandboxFrame key={run} html={page} page={files} title={t('file.preview')} class={full ? 'h-full rounded-none! border-0!' : 'h-full'} onLog={onLog} />
        </Fill>
      ) : (
        // Shown once its files are here, so it does not render twice
        <div class="grid h-full place-items-center rounded-xl border border-line">
          <Spinner class="size-5 text-faint" />
        </div>
      )}
      {logOpen && (
        <Modal title={t('file.logTitle')} onClose={() => setLogOpen(false)} wide>
          <ul tabIndex={0} class="max-h-[60vh] space-y-1 overflow-y-auto font-mono text-xs">
            {log.entries.map((l, i) => (
              <li key={i} class={cx('flex gap-2 rounded-md px-2 py-1 break-all whitespace-pre-wrap', isProblem(l) ? 'bg-danger-soft text-danger' : l.level === 'warn' ? 'bg-warn-soft text-warn' : 'text-ink')}>
                <span class="shrink-0 opacity-70">{LOG_LABELS[l.level]()}</span>
                <span class="min-w-0">{l.text}</span>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </>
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
    const el = ref.current;
    if (!el) return;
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
      class="static m-0 block h-full w-full overflow-visible border-0 bg-transparent p-0 open:fixed open:inset-0 open:bg-white"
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
