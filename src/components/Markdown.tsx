import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { render as renderInto } from 'preact';
import { cx } from './ui';
import { settings } from '../state/settings';
import { loadTwice } from '../lib/load-twice';
import { isOneOf } from '../lib/parse';
import { CodeRun, RUN_KINDS } from './CodeRun';
import { fileLink } from './extensions';
import { type RunPlace } from '../lib/sandbox/shell';
import { t } from './messages';
import { drawStreaming, type Drawn } from './markdown-stream';

/**
 * The renderer (marked, DOMPurify) is a chunk of its own, fetched from startup on beside the first script rather than
 * in it. The app shows its first screen only once it has settled (App.tsx), so no text is ever shown before it can be
 * rendered; if it could not be loaded (offline before it was cached), texts show as they are
 */
const renderer = signal<typeof import('../lib/markdown/render') | null>(null);
export const markdownSettled = signal(false);
loadTwice(() => import('../lib/markdown/render'))
  .then(
    (m) => (renderer.value = m),
    (e: unknown) => console.warn('Could not load the Markdown renderer', e)
  )
  .finally(() => (markdownSettled.value = true));

/** Show or hide the result of a code block's "run" button, right under the block; its code runs at `place` */
function toggleRun(btn: HTMLElement, place: RunPlace) {
  const block = btn.closest('.code-block');
  const kind = btn.dataset.run;
  if (!block || !isOneOf(RUN_KINDS, kind)) return;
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
  renderInto(<CodeRun kind={kind} code={block.querySelector('code')?.textContent ?? ''} place={place} />, box);
}

/**
 * Show the links to paths an answer's text holds as the feature that registered fileLink draws them (once the answer
 * is written): a link that is all of its paragraph takes the paragraph's place. The roots drawn, to let go of later
 */
function showFileLinks(el: HTMLElement, messageId: string): Element[] {
  const Link = fileLink.Component;
  if (!Link) return [];
  return [...el.querySelectorAll<HTMLElement>('[data-file]')].map((span) => {
    const p = span.parentElement;
    const alone = p?.tagName === 'P' && [...p.childNodes].every((n) => n === span || (n.nodeType === Node.TEXT_NODE && !n.textContent?.trim()));
    let root: Element = span;
    if (alone && p) {
      root = document.createElement('div');
      p.replaceWith(root);
    }
    renderInto(<Link path={span.dataset.file ?? ''} label={span.textContent ?? ''} messageId={messageId} alone={alone} />, root);
    return root;
  });
}

/**
 * Renders Markdown (as sanitized nodes from renderMarkdown; no HTML string is inserted). citations: the addresses [n]
 * links to, the same array while they are the same; place: where its code blocks' JavaScript and Python run; answer:
 * the answer whose text it is, whose links to paths show the files they name (fileLink)
 */
export function Markdown({ text, streaming, citations, place, answer, class: className }: { text: string; streaming?: boolean; citations?: string[]; place: RunPlace; answer?: string; class?: string }) {
  const md = renderer.value;
  const ref = useRef<HTMLDivElement>(null);
  const links = useRef<Element[]>([]);
  const dropLinks = () => {
    for (const root of links.current) renderInto(null, root);
    links.current = [];
  };
  useEffect(() => dropLinks, []);
  const [hlReady, setHlReady] = useState(() => !!md?.isHighlighterReady());

  useEffect(() => {
    if (md && !streaming && !hlReady && /```/.test(text)) {
      md.ensureHighlighter().then(() => setHlReady(true));
    }
  }, [md, streaming, text, hlReady]);

  // While streaming: what is drawn of the text so far
  const drawn = useRef<Drawn | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!md) {
      el.textContent = text;
      return;
    }
    dropLinks();
    if (!streaming) {
      drawn.current = null;
      el.replaceChildren(md.renderMarkdownCached(text, { highlight: hlReady, citations }));
      if (answer) links.current = showFileLinks(el, answer);
      return;
    }
    drawn.current = drawStreaming(md, el, text, citations, drawn.current);
  }, [md, text, streaming, hlReady, citations, answer]);

  const onClick = async (e: MouseEvent) => {
    if (!(e.target instanceof Element)) return;
    const runBtn = e.target.closest<HTMLElement>('[data-run]');
    if (runBtn) return toggleRun(runBtn, place);
    const btn = e.target.closest<HTMLElement>('[data-copy]');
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
    const el = ref.current;
    if (!el) return;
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
