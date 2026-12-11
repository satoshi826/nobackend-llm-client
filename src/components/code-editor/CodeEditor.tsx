// A file's text in CodeMirror, edited: only the lines in view are drawn, and the language of the file's extension
// highlights it as it loads, so a long text opens at once. Its tools (what the text is, wrapping, search, copy) go
// where the one showing it puts them
import './styles';
import { createPortal } from 'preact/compat';
import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Compartment, EditorState, Text, Transaction } from '@codemirror/state';
import { EditorView, drawSelection, dropCursor, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, isolateHistory } from '@codemirror/commands';
import { closeSearchPanel, highlightSelectionMatches, openSearchPanel, searchKeymap, searchPanelOpen } from '@codemirror/search';
import { bracketMatching, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { tagHighlighter, tags } from '@lezer/highlight';
import { formatNumber, getLang } from '../../lib/i18n';
import { copyText } from '../clipboard';
import { Icon, IconButton, cx } from '../ui';
import { languageName, loadLanguage } from './languages';
import { t } from './messages';
import { searchBox } from './search';

/** What the one showing the editor can do to it */
export interface CodeEditorControl {
  /** Back to the saved text, as a change that can be undone */
  revert(): void;
}

export interface CodeEditorProps {
  /**
   * The saved text, which the edit starts from. A newer one takes its place: the editor shows it where nothing was
   * changed, and keeps the changes otherwise
   */
  text: string;
  /** The file's extension, which names its language */
  lang: string;
  /** The text's accessible name */
  label: string;
  /**
   * Called when the text comes to differ from the saved one, or no longer does, and on each change while it does, with
   * how to read it (reading a long text takes time: only when it is needed)
   */
  onChange(changed: boolean, read: () => string): void;
  /** Where its tools go; none while null (it is not on screen) */
  tools: HTMLElement | null;
  /** Given what the editor can be asked to do, once it is made */
  control?: RefObject<CodeEditorControl | null>;
  class?: string;
}

/**
 * The words CodeMirror itself shows (the panel that asks for a line) or tells screen readers, in the app's language, by
 * the phrase CodeMirror asks for ($ stands for a number it puts in)
 */
const phrases = (): Record<string, string> => ({
  'Go to line': t('editor.goToLine'),
  go: t('editor.go'),
  close: t('editor.close'),
  'replaced match on line $': t('editor.replacedOnLine', { n: '$' }),
  'replaced $ matches': t('editor.replacedMatches', { n: '$' }),
  'current match': t('editor.currentMatch'),
  'on line': t('editor.onLine'),
  'Selection deleted': t('editor.selectionDeleted'),
  'Control character': t('editor.controlCharacter')
});

/**
 * Syntax colours as the chat's code blocks have them: each kind of token gets the class highlight.js gives the same
 * kind, coloured by the app's highlight.js theme (styles.css)
 */
const highlighter = tagHighlighter([
  { tag: tags.comment, class: 'hljs-comment' },
  { tag: tags.quote, class: 'hljs-quote' },
  { tag: tags.keyword, class: 'hljs-keyword' },
  { tag: tags.typeName, class: 'hljs-type' },
  { tag: [tags.string, tags.special(tags.string), tags.attributeValue, tags.link], class: 'hljs-string' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom, tags.color, tags.unit], class: 'hljs-number' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.className, tags.heading], class: 'hljs-title' },
  { tag: [tags.self, tags.constant(tags.variableName), tags.standard(tags.variableName), tags.special(tags.variableName)], class: 'hljs-variable' },
  { tag: [tags.propertyName, tags.attributeName], class: 'hljs-attr' },
  { tag: tags.tagName, class: 'hljs-name' },
  { tag: tags.angleBracket, class: 'hljs-tag' },
  { tag: [tags.meta, tags.documentMeta, tags.annotation, tags.processingInstruction], class: 'hljs-meta' },
  { tag: tags.inserted, class: 'hljs-addition' },
  { tag: tags.deleted, class: 'hljs-deletion' },
  { tag: tags.emphasis, class: 'hljs-emphasis' },
  { tag: tags.strong, class: 'hljs-strong' }
]);

/** A colour at a share of its strength over what is behind it */
const tint = (color: string, percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;

/** The design system's tokens (tokens.css) on CodeMirror's parts: they follow the theme as the rest of the app does */
const theme = EditorView.theme({
  '&': { color: 'var(--ink)', backgroundColor: 'transparent', fontSize: '13px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.75' },
  '.cm-content': { padding: '8px 0', caretColor: 'var(--ink-strong)' },
  '.cm-line': { padding: '0 12px 0 4px' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ink-strong)' },
  '.cm-selectionBackground': { backgroundColor: tint('var(--accent)', 22) },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { backgroundColor: tint('var(--accent)', 32) },
  // Line numbers in a quieter colour than the text, and the current line's as bright as headings; no line beside them
  '.cm-gutters': { backgroundColor: 'transparent', color: 'color-mix(in srgb, var(--muted) 50%, var(--faint))', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 8px 0 12px', minWidth: '32px' },
  '.cm-activeLine': { backgroundColor: 'var(--glass)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--ink-strong)' },
  // The other places the selected text is: only edged, to tell them from the selection and from search matches
  '.cm-selectionMatch': { backgroundColor: 'transparent', outline: '1px solid var(--line-strong)', borderRadius: '2px' },
  // Search matches faintly filled, the current one filled with the accent (its text dark on it)
  '.cm-searchMatch': { backgroundColor: 'var(--accent-soft)', borderRadius: '2px' },
  '.cm-searchMatch.cm-searchMatch-selected, .cm-searchMatch.cm-searchMatch-selected *': { backgroundColor: 'var(--accent)', color: 'var(--accent-ink)' },
  '&.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--accent-soft)', outline: '1px solid var(--line-strong)' },
  '&.cm-focused .cm-nonmatchingBracket, .cm-specialChar': { color: 'var(--danger)' },
  // Panels take no room of their own: the search box floats over the text, at the top right
  '.cm-panels': { backgroundColor: 'transparent', color: 'var(--ink)' },
  '.cm-panels.cm-panels-top': { borderBottom: 'none' },
  '.cm-panels.cm-panels-bottom': { borderTop: 'none' },
  '.cm-find': { position: 'absolute', top: '8px', right: '8px', width: 'min(24rem, calc(100% - 16px))' },
  // The panel that asks for a line, as the app's fields and buttons look. CodeMirror's own rules for it name .cm-panel
  // too: these do as well, to come after them
  '.cm-panel.cm-dialog': {
    padding: '6px 44px 6px 8px',
    backgroundColor: 'color-mix(in srgb, var(--bg) 82%, var(--glass-strong))',
    borderBottom: '1px solid var(--line)',
    fontFamily: 'var(--font-sans)',
    fontSize: '13px'
  },
  '.cm-panel.cm-dialog label, .cm-panel.cm-dialog .cm-button': { margin: '3px 6px 3px 0', verticalAlign: 'middle' },
  '.cm-panel.cm-dialog label': { display: 'inline-flex', alignItems: 'center', gap: '6px', minHeight: '30px', color: 'var(--muted)' },
  '.cm-textfield': {
    boxSizing: 'border-box',
    minHeight: '30px',
    padding: '4px 10px',
    border: '1px solid var(--line)',
    borderRadius: '10px',
    backgroundColor: 'var(--sunken)',
    color: 'var(--ink)',
    font: 'inherit',
    transition: 'border-color 200ms'
  },
  '.cm-textfield:hover, .cm-textfield:focus': { borderColor: 'var(--line-strong)', outline: 'none' },
  '.cm-button': {
    boxSizing: 'border-box',
    minHeight: '30px',
    padding: '4px 10px',
    border: '1px solid var(--line)',
    borderRadius: '10px',
    backgroundColor: 'var(--glass)',
    backgroundImage: 'none',
    color: 'var(--ink)',
    font: 'inherit',
    cursor: 'pointer',
    transition: 'background-color 200ms, border-color 200ms, transform 80ms'
  },
  '.cm-button:hover': { backgroundColor: 'var(--glass-strong)', borderColor: 'var(--line-strong)' },
  '.cm-button:active': { backgroundImage: 'none', transform: 'scale(.97)' },
  '.cm-panel.cm-dialog .cm-dialog-close': {
    top: '6px',
    right: '6px',
    width: '32px',
    height: '32px',
    borderRadius: '999px',
    color: 'var(--muted)',
    fontSize: '20px',
    lineHeight: '1',
    cursor: 'pointer',
    transition: 'background-color 200ms, color 200ms, transform 80ms'
  },
  '.cm-panel.cm-dialog .cm-dialog-close:hover': { backgroundColor: 'var(--glass-strong)', color: 'var(--ink)' },
  '.cm-panel.cm-dialog .cm-dialog-close:active': { transform: 'scale(.97)' }
});

/** Line numbers (the current one brighter), the colours, and filling the box it is given, scrolling inside it */
const look = [lineNumbers(), highlightActiveLineGutter(), highlightActiveLine(), highlightSpecialChars(), drawSelection(), syntaxHighlighting(highlighter), theme, EditorView.theme({ '&': { height: '100%' } })];

/** Where an editor's language, its words, its text's name and the wrapping of its lines go, to be changed as it shows */
const slots = { language: new Compartment(), words: new Compartment(), label: new Compartment(), wrap: new Compartment() };

const named = (label: string) => EditorView.contentAttributes.of({ 'aria-label': label });

/** Whether long lines wrap: on at first, and kept as last chosen while the app is open (not stored) */
let wrapping = true;
const wrapLines = (on: boolean) => (on ? EditorView.lineWrapping : []);

/**
 * The close button of the panel that asks for a line shows only a mark (×): it says its name in the app's tooltip, as the
 * app's own icon buttons do
 */
const namedPanelButtons = EditorView.updateListener.of((u) => {
  for (const b of u.view.dom.querySelectorAll(':scope > .cm-panels .cm-dialog button[aria-label]:not([data-tip])')) b.setAttribute('data-tip', b.getAttribute('aria-label') ?? '');
});

/** The change that turns one text into another: what lies between the start and the end they share */
function changeBetween(from: string, to: string): { from: number; to: number; insert: string } {
  const most = Math.min(from.length, to.length);
  let start = 0;
  while (start < most && from.charCodeAt(start) === to.charCodeAt(start)) start++;
  let end = 0;
  while (end < most - start && from.charCodeAt(from.length - 1 - end) === to.charCodeAt(to.length - 1 - end)) end++;
  return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
}

export function CodeEditor({ text, lang, label, onChange, tools, control, class: className }: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const report = useRef(onChange);
  report.current = onChange;
  // The saved text as the editor holds it, which changes are measured against (set as the editor is made)
  const base = useRef(Text.empty);
  const words = phrases();
  // The app's language and the name the words and the text were last given in
  const given = useRef({ ui: getLang(), label });
  const [lines, setLines] = useState(0);
  const [wrap, setWrap] = useState(wrapping);

  // Drawn with the rest of what shows, so nothing moves a frame later. Made once: what changes later reaches it through
  // the effects below
  useLayoutEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const state = EditorState.create({
      doc: text,
      extensions: [
        look,
        slots.language.of([]),
        slots.words.of(EditorState.phrases.of(words)),
        slots.label.of(named(label)),
        slots.wrap.of(wrapLines(wrap)),
        searchBox(),
        namedPanelButtons,
        history(),
        dropCursor(),
        indentOnInput(),
        bracketMatching(),
        highlightSelectionMatches(),
        keymap.of([...defaultKeymap, ...searchKeymap, ...historyKeymap]),
        EditorView.updateListener.of((u) => {
          if (!u.docChanged) return;
          setLines(u.state.doc.lines);
          report.current(!u.state.doc.eq(base.current), () => u.state.doc.toString());
        })
      ]
    });
    base.current = state.doc;
    const v = new EditorView({ state, parent });
    view.current = v;
    setLines(state.doc.lines);
    // A step of its own in the undo history, not joined to the typing just before it
    if (control) control.current = { revert: () => v.dispatch({ changes: changeBetween(v.state.doc.toString(), base.current.toString()), annotations: isolateHistory.of('full') }) };
    // Esc closes the panel that asks for a line, or the search box, before anything around the editor (the preview, whose
    // own Esc runs first, on the way down) closes
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !(e.target instanceof Element) || !v.dom.contains(e.target)) return;
      const dialog = e.target.closest('.cm-dialog');
      if (dialog) dialog.querySelector<HTMLElement>('.cm-dialog-close')?.click();
      else if (searchPanelOpen(v.state)) closeSearchPanel(v);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    addEventListener('keydown', onKey, true);
    return () => {
      removeEventListener('keydown', onKey, true);
      v.destroy();
      view.current = null;
      if (control) control.current = null;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- made once (above)
  }, []);

  // A newer saved text: shown in place of the old one where nothing was changed (only what differs, so the cursor and the
  // scroll stay, and not as a change to undo), else the changes are kept and measured against it
  const shown = useRef(text);
  useLayoutEffect(() => {
    const v = view.current;
    if (!v || shown.current === text) return;
    shown.current = text;
    const was = base.current;
    base.current = v.state.toText(text);
    if (v.state.doc.eq(was)) v.dispatch({ changes: changeBetween(v.state.doc.toString(), base.current.toString()), annotations: Transaction.addToHistory.of(false) });
    else report.current(!v.state.doc.eq(base.current), () => v.state.doc.toString());
  }, [text]);

  useEffect(() => {
    let alive = true;
    loadLanguage(lang)?.then(
      (support) => alive && view.current?.dispatch({ effects: slots.language.reconfigure(support) }),
      (e: unknown) => console.warn('Could not load the language of the code editor', e)
    );
    return () => {
      alive = false;
    };
  }, [lang]);

  // The words follow the app's language, and the name what shows it gives
  const ui = getLang();
  useEffect(() => {
    const v = view.current;
    if (!v || (given.current.ui === ui && given.current.label === label)) return;
    given.current = { ui, label };
    v.dispatch({ effects: [slots.words.reconfigure(EditorState.phrases.of(words)), slots.label.reconfigure(named(label))] });
    // oxlint-disable-next-line react/exhaustive-deps -- the words are made anew on each render, in the language ui names
  }, [ui, label]);

  const toggleWrap = () => {
    wrapping = !wrap;
    setWrap(wrapping);
    view.current?.dispatch({ effects: slots.wrap.reconfigure(wrapLines(wrapping)) });
  };
  const run = (f: (v: EditorView) => unknown) => () => view.current && f(view.current);
  return (
    <>
      {tools &&
        createPortal(
          <>
            {/* What the text is, where there is room for it */}
            <span class="hidden min-w-0 items-center gap-1 pr-1 text-xs text-muted sm:flex">
              <span class="truncate text-ink">{languageName(lang) ?? t('editor.plainText')}</span>
              <span aria-hidden="true">·</span>
              <span class="shrink-0 tabular-nums">{lines === 1 ? t('editor.oneLine') : t('editor.lines', { n: formatNumber(lines) })}</span>
            </span>
            <IconButton class="shrink-0 aria-pressed:bg-accent-soft aria-pressed:text-ink-strong" label={t('editor.wrap')} aria-pressed={wrap} onClick={toggleWrap}>
              <Icon name="wrap" />
            </IconButton>
            <IconButton class="shrink-0" label={t('editor.search')} onClick={run(openSearchPanel)}>
              <Icon name="search" />
            </IconButton>
            <IconButton class="shrink-0" label={t('editor.copy')} onClick={run((v) => copyText(v.state.doc.toString()))}>
              <Icon name="copy" />
            </IconButton>
          </>,
          tools
        )}
      {/* Framed as the chat's code blocks are */}
      <div ref={host} class={cx('min-h-0 min-w-0 overflow-clip rounded-xl border border-line bg-sunken transition focus-within:border-line-strong', className)} />
    </>
  );
}
