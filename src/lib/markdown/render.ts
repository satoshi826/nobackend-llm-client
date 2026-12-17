// Markdown → sanitized DOM nodes.
// - raw HTML is never rendered (shown escaped)
// - external images are not loaded but replaced with links (prevents data exfiltration via image URLs)
// - links open in a new tab + noopener noreferrer; a link to a path is text marked with the path (data-file)
// - DOMPurify sanitizes once and hands back DOM nodes, so no HTML string is ever parsed into the page
//   (no innerHTML, and no second parse that could change what was sanitized)
import { Marked, type Tokens } from 'marked';
import DOMPurify from 'dompurify';
import { t } from './messages';

let highlighter: typeof import('./highlight') | null = null;
let loading: Promise<void> | null = null;

/** Load highlight.js only when needed */
export function ensureHighlighter(): Promise<void> {
  if (highlighter) return Promise.resolve();
  if (!loading) {
    loading = import('./highlight').then((m) => {
      highlighter = m;
    });
  }
  return loading;
}

export function isHighlighterReady(): boolean {
  return highlighter !== null;
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Code block languages that can be run in the sandbox, and how (JavaScript and Python by the shell's node and python3) */
export const RUNNABLE: Record<string, 'html' | 'svg' | 'js' | 'py'> = { html: 'html', htm: 'html', svg: 'svg', js: 'js', javascript: 'js', py: 'py', python: 'py' };

function makeMarked(highlight: boolean): Marked {
  const m = new Marked({ gfm: true, breaks: true });
  m.use({
    renderer: {
      html(token: Tokens.HTML | Tokens.Tag) {
        return escapeHtml(token.text);
      },
      link(token: Tokens.Link) {
        // Besides the DOMPurify hook, drop anything but safe schemes here too (defence in depth)
        const inner = this.parser.parseInline(token.tokens);
        const href = token.href ?? '';
        // A path (no scheme): kept on the text, which the Markdown component may show as the file it names in the
        // working folder; never a link the browser follows
        if (!/^(https?:|mailto:|#)/i.test(href)) return /^[a-z][a-z0-9+.-]*:/i.test(href) || !href ? `<span>${inner}</span>` : `<span data-file="${escapeHtml(href)}">${inner}</span>`;
        // A link's title shows as the app's tooltip (components/tooltip.ts)
        const title = token.title ? ` data-tip="${escapeHtml(token.title)}"` : '';
        return `<a href="${escapeHtml(href)}"${title}>${inner}</a>`;
      },
      image(token: Tokens.Image) {
        const label = escapeHtml(token.text || token.title || t('image.alt'));
        const href = token.href ?? '';
        if (!/^https?:\/\//i.test(href)) return `<span class="md-img-blocked">${t('image.blocked', { label })}</span>`;
        return `<a href="${escapeHtml(href)}" class="md-img-link" data-tip="${escapeHtml(t('image.externalTitle'))}">🖼 ${label}</a>`;
      },
      code(token: Tokens.Code) {
        const [first = ''] = (token.lang ?? '').trim().split(/\s+/);
        const lang = first.toLowerCase();
        const raw = token.text;
        let body: string | null = null;
        if (highlight && highlighter) body = highlighter.highlight(raw, lang);
        const codeHtml = body ?? escapeHtml(raw);
        const langLabel = lang ? `<span class="code-lang">${escapeHtml(lang)}</span>` : '<span class="code-lang">text</span>';
        // HTML, SVG, JavaScript and Python can be run in the sandbox (the Markdown component handles data-run)
        const kind = RUNNABLE[lang];
        const run = kind ? `<button type="button" class="code-copy" data-run="${kind}">${escapeHtml(t('code.run'))}</button>` : '';
        return `<div class="code-block"><div class="code-head">${langLabel}${run}<button type="button" class="code-copy" data-copy>${escapeHtml(t('code.copy'))}</button></div><pre><code class="hljs">${codeHtml}</code></pre></div>`;
      }
    }
  });
  return m;
}

const markedPlain = makeMarked(false);
const markedHl = makeMarked(true);

// DOMPurify config: make links safe
let hooked = false;
function setupPurify() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      const href = node.getAttribute('href') ?? '';
      if (!/^(https?:|mailto:|#)/i.test(href)) node.removeAttribute('href');
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer nofollow');
    }
  });
}

const PURIFY_CONFIG = {
  ALLOWED_TAGS: [
    'a', 'b', 'blockquote', 'br', 'button', 'code', 'del', 'div', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'input',
    'li', 'ol', 'p', 'pre', 's', 'span', 'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul'
  ],
  ALLOWED_ATTR: ['href', 'data-tip', 'class', 'type', 'checked', 'disabled', 'data-copy', 'data-run', 'data-file', 'align', 'start'],
  ALLOW_DATA_ATTR: false,
  FORBID_ATTR: ['style', 'id', 'name']
};

/** Code longer than this is shown as it is: highlighting it would hold up the page */
export const HIGHLIGHT_MAX = 200_000;

/**
 * Code (a file's text) highlighted as the language a name or file extension stands for, as sanitized nodes; null
 * while the highlighter is not loaded, for a language it does not know, or for code too long to highlight
 */
export function renderCode(code: string, lang: string): DocumentFragment | null {
  if (!highlighter || code.length > HIGHLIGHT_MAX || !DOMPurify.isSupported) return null;
  const html = highlighter.highlightAs(code, lang);
  return html === null ? null : DOMPurify.sanitize(html, { ALLOWED_TAGS: ['span'], ALLOWED_ATTR: ['class'], RETURN_DOM_FRAGMENT: true });
}

/** Convert Venice citation markers ^1^ / ^1,2^ into links to the sources */
export function linkCitations(src: string, citations: string[]): string {
  if (!citations.length) return src;
  return src.replace(/\^(\d{1,2}(?:\s*,\s*\d{1,2})*)\^/g, (_m, nums: string) =>
    nums
      .split(',')
      .map((n) => {
        const i = Number(n.trim());
        const url = citations[i - 1];
        if (!url || !/^https?:\/\//i.test(url)) return `[${i}]`;
        // encodeURIComponent does not encode parentheses, so replace them explicitly
        const safe = url.replace(/[()\s<>]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
        return `[\\[${i}\\]](${safe})`;
      })
      .join('')
  );
}

/** Markdown → sanitized nodes ready to insert. Never throws: if anything fails, the source is shown as plain text */
export function renderMarkdown(src: string, opts: { highlight: boolean; citations?: string[] }): DocumentFragment {
  const asText = () => {
    const f = document.createDocumentFragment();
    f.textContent = src;
    return f;
  };
  // Where DOMPurify is unavailable it returns the input untouched, so show the text in that case
  if (!DOMPurify.isSupported) return asText();
  try {
    setupPurify();
    const linked = opts.citations?.length ? linkCitations(src, opts.citations) : src;
    const html = (opts.highlight ? markedHl : markedPlain).parse(linked, { async: false });
    const nodes = DOMPurify.sanitize(html, { ...PURIFY_CONFIG, RETURN_DOM_FRAGMENT: true });
    // Code blocks and tables scroll sideways: a keyboard reaches them to scroll (set here, after sanitizing, so the
    // model's own HTML can't set tab stops)
    for (const el of nodes.querySelectorAll('pre, table')) el.setAttribute('tabindex', '0');
    // DOMPurify gives nothing back when its own parsing fails
    return nodes.hasChildNodes() || !src.trim() ? nodes : asText();
  } catch (e) {
    console.error('[markdown] Could not render; showing plain text', e);
    return asText();
  }
}

// ---- Streaming ----
const LIST_OR_INDENT = /^(\s|[-*+](\s|$)|\d{1,9}([.)](\s|$)|$))/;

/** Finished answers rendered before, by source and options: a view that is drawn again (a chat opened again) clones them */
const rendered = new Map<string, DocumentFragment>();
const RENDERED_MAX = 400;

/**
 * renderMarkdown for text that is finished (not one being streamed): the same nodes, from a cache when rendered
 * before. Parsing, sanitizing and highlighting cost far more than cloning the result
 */
export function renderMarkdownCached(src: string, opts: { highlight: boolean; citations?: string[] }): DocumentFragment {
  const key = `${opts.highlight ? 1 : 0}\u0000${opts.citations?.join('\u0001') ?? ''}\u0000${src}`;
  let frag = rendered.get(key);
  if (frag) {
    // Most recently used last, so the oldest goes first
    rendered.delete(key);
  } else {
    frag = renderMarkdown(src, opts);
    const oldest = rendered.keys().next();
    if (rendered.size >= RENDERED_MAX && !oldest.done) rendered.delete(oldest.value);
  }
  rendered.set(key, frag);
  return document.importNode(frag, true);
}

/**
 * While a reply streams in, where the part that later text can no longer change ends: after the last blank line
 * outside a code fence that is followed by the start of a new top-level block (not an indented line or a list item,
 * which could still belong to the block above). `from` is an earlier `end`, so each call scans only the text after it.
 * Rendering the settled part once and only the rest on every update keeps long replies cheap; the finished reply
 * is rendered whole again. `code`: when the text ends inside a code fence that starts a line and whose first line is
 * complete, where its code starts (else -1): the code then only grows, as long as no line closes the fence
 */
export function settledEnd(src: string, from = 0): { end: number; code: number } {
  let end = from;
  let fence: RegExp | null = null;
  let code = -1;
  let blank = -1;
  for (let pos = from; pos < src.length; ) {
    const nl = src.indexOf('\n', pos);
    const line = src.slice(pos, nl < 0 ? src.length : nl);
    if (fence) {
      if (fence.test(line)) fence = null;
    } else if (!line.trim()) {
      if (nl >= 0) blank = nl + 1;
    } else {
      if (blank >= 0 && !LIST_OR_INDENT.test(line)) end = blank;
      blank = -1;
      const [, opening] = /^ {0,3}(`{3,}|~{3,})/.exec(line) ?? [];
      if (opening) {
        fence = new RegExp(`^ {0,3}${opening.startsWith('`') ? '`' : '~'}{${opening.length},}\\s*$`);
        code = line[0] !== ' ' && nl >= 0 ? nl + 1 : -1;
      }
    }
    if (nl < 0) break;
    pos = nl + 1;
  }
  return { end, code: fence ? code : -1 };
}
