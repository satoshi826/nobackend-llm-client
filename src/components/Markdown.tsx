import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { render as renderInto } from 'preact';
import { cx } from './ui';
import { settings } from '../state/settings';
import { CodeRun } from './CodeRun';
import { t } from './messages';

/**
 * The renderer (marked, DOMPurify) is a chunk of its own, fetched from startup on beside the first script rather than
 * in it. The app shows its first screen only once it has settled (App.tsx), so no text is ever shown before it can be
 * rendered; if it could not be loaded (offline before it was cached), texts show as they are
 */
const renderer = signal<typeof import('../lib/markdown/render') | null>(null);
export const markdownSettled = signal(false);
import('../lib/markdown/render')
  .then(
    (m) => (renderer.value = m),
    (e) => console.warn('Could not load the Markdown renderer', e)
  )
  .finally(() => (markdownSettled.value = true));

/** Show or hide the result of a code block's "run" button, right under the block */
function toggleRun(btn: HTMLElement) {
  const block = btn.closest('.code-block');
  if (!block) return;
  const open = block.nextElementSibling?.classList.contains('code-run') ? block.nextElementSibling : null;
  if (open) {
    renderInto(null, open);
    open.remove();
    btn.setAttribute('aria-pressed', 'false');
    return;
  }
  const box = document.createElement('div');
  box.className = 'code-run';
  block.after(box);
  btn.setAttribute('aria-pressed', 'true');
  renderInto(<CodeRun kind={btn.dataset.run as 'html' | 'svg' | 'js'} code={block.querySelector('code')?.textContent ?? ''} />, box);
}

/** Renders Markdown (as sanitized nodes from renderMarkdown; no HTML string is inserted) */
export function Markdown({ text, streaming, citations, class: className }: { text: string; streaming?: boolean; citations?: string[]; class?: string }) {
  const md = renderer.value;
  const ref = useRef<HTMLDivElement>(null);
  const [hlReady, setHlReady] = useState(() => !!md?.isHighlighterReady());

  useEffect(() => {
    if (md && !streaming && !hlReady && /```/.test(text)) {
      md.ensureHighlighter().then(() => setHlReady(true));
    }
  }, [md, streaming, text, hlReady]);

  // The same addresses keep the same array, so a new array from the parent with nothing changed renders nothing again
  const cites = citations?.join('|') ?? '';
  const kept = useRef({ cites, citations });
  if (kept.current.cites !== cites) kept.current = { cites, citations };
  const cited = kept.current.citations;

  // While streaming: the source already rendered for good (see settledEnd) and how many child nodes it made; and the
  // code fence still open at the end, once drawn: where its code starts in the source, and the text node holding it
  const settled = useRef<{ src: string; cites: string; nodes: number; open: { at: number; code: Text } | null } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!md) {
      el.textContent = text;
      return;
    }
    if (!streaming) {
      settled.current = null;
      el.replaceChildren(md.renderMarkdownCached(text, { highlight: hlReady, citations: cited }));
      return;
    }
    let s = settled.current;
    if (!s || s.cites !== cites || !text.startsWith(s.src)) {
      el.textContent = '';
      s = settled.current = { src: '', cites, nodes: 0, open: null };
    }
    const { end, code } = md.settledEnd(text, s.src.length);
    // Code is shown as it is, but for the last line end (a carriage return or a NUL is left to the parser)
    const codeEnd = text.endsWith('\n') ? -1 : undefined;
    // The code of a block still being written: the new code is added to what is drawn, not the block parsed again
    const o = s.open;
    const added = o && o.at === code && end === s.src.length ? text.slice(code + o.code.length, codeEnd) : null;
    if (added !== null && !/[\r\0]/.test(added)) {
      o!.code.appendData(added);
      return;
    }
    // No highlighting while streaming (expensive, and the code is incomplete)
    const render = (src: string) => md.renderMarkdown(src, { highlight: false, citations: cited });
    while (el.childNodes.length > s.nodes) el.lastChild!.remove();
    if (end > s.src.length) {
      el.append(render(text.slice(s.src.length, end)));
      s.src = text.slice(0, end);
      s.nodes = el.childNodes.length;
    }
    el.append(render(text.slice(end)));
    // The open block drawn here as its code is, ready for more (citations may change the text: not then)
    const shown = code < 0 || cited?.length ? null : el.lastElementChild?.matches('.code-block') ? el.lastElementChild.querySelector('code') : null;
    if (shown && shown.textContent === text.slice(code, codeEnd) && shown.childNodes.length <= 1) {
      if (!shown.firstChild) shown.append('');
      s.open = { at: code, code: shown.firstChild as Text };
    } else s.open = null;
  }, [md, text, streaming, hlReady, cites, cited]);

  const onClick = async (e: MouseEvent) => {
    const runBtn = (e.target as HTMLElement).closest('[data-run]') as HTMLElement | null;
    if (runBtn) return toggleRun(runBtn);
    const btn = (e.target as HTMLElement).closest('[data-copy]') as HTMLElement | null;
    if (!btn) return;
    const code = btn.closest('.code-block')?.querySelector('code')?.textContent ?? '';
    try {
      await navigator.clipboard.writeText(code);
      btn.textContent = t('md.copied');
      setTimeout(() => (btn.textContent = t('md.copy')), 1500);
    } catch {
      btn.textContent = t('md.copyFailed');
    }
  };

  return <div ref={ref} class={cx('md', !md && 'whitespace-pre-wrap', streaming && 'streaming-caret', !settings.value.codeRunButtons && 'md-no-run', className)} onClick={onClick} />;
}

/**
 * Code (a file's text) as it is, highlighted once the highlighter is loaded when `lang` (a language or a file's
 * extension) names a language it knows
 */
export function Code({ text, lang, class: className }: { text: string; lang: string; class?: string }) {
  const md = renderer.value;
  const ref = useRef<HTMLElement>(null);
  const [hlReady, setHlReady] = useState(() => !!md?.isHighlighterReady());
  const wanted = !!lang && !!md && text.length <= md.HIGHLIGHT_MAX;

  useEffect(() => {
    if (md && wanted && !hlReady) void md.ensureHighlighter().then(() => setHlReady(true));
  }, [md, wanted, hlReady]);

  useLayoutEffect(() => {
    const el = ref.current!;
    const nodes = md && wanted && hlReady ? md.renderCode(text, lang) : null;
    if (nodes) el.replaceChildren(nodes);
    else el.textContent = text;
  }, [md, text, lang, wanted, hlReady]);

  return (
    <pre class={className}>
      <code ref={ref} class="hljs" />
    </pre>
  );
}
