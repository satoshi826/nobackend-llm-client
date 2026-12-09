// A file's text in CodeMirror: read (selectable, searchable) or edited. Only the lines in view are drawn, and the
// language of the file's extension highlights it as it loads, so a long text opens at once
import './styles';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, drawSelection, dropCursor, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { closeSearchPanel, highlightSelectionMatches, openSearchPanel, searchKeymap, searchPanelOpen } from '@codemirror/search';
import { bracketMatching, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { tagHighlighter, tags } from '@lezer/highlight';
import { formatNumber, getLang } from '../../lib/i18n';
import { copyText } from '../clipboard';
import { Icon, IconButton, cx } from '../ui';
import { languageName, loadLanguage } from './languages';
import { t } from './messages';
import { searchBox } from './search';

export interface CodeEditorProps {
  /** The text shown; while editing, the text the edit starts from */
  text: string;
  /** The file's extension, which names its language */
  lang: string;
  /** The text's accessible name */
  label: string;
  /**
   * Makes it an editor: called on each change with whether the text differs from `text`, and how to read it (reading a
   * long text takes time: only when it is needed)
   */
  onChange?(changed: boolean, read: () => string): void;
  /** Takes the focus once drawn */
  autoFocus?: boolean;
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

/** What reading and editing share: line numbers (the current one brighter), the colours */
const common: Extension = [lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), drawSelection(), syntaxHighlighting(highlighter), theme];

/** An editor fills the box it is given and scrolls inside it; a text read is as tall as its lines */
const filling = EditorView.theme({ '&': { height: '100%' } });

/** The text's name, and for reading a way to reach it with the keyboard (an editor's text takes the focus itself) */
const contentAttributes = (label: string, editing: boolean) => EditorView.contentAttributes.of(editing ? { 'aria-label': label } : { 'aria-label': label, tabindex: '0' });

/** Where an editor's language, its words, its text's name and the wrapping of its lines go, to be changed as it shows */
const slots = { language: new Compartment(), words: new Compartment(), label: new Compartment(), wrap: new Compartment() };

/** Whether long lines wrap: on at first, and kept as last chosen while the app is open (not stored) */
let wrapping = true;
const wrapLines = (on: boolean) => (on ? EditorView.lineWrapping : []);

/**
 * The close button of the panel that asks for a line shows only a mark (×): it says its name in the app's tooltip, as the
 * app's own icon buttons do
 */
const namedPanelButtons = EditorView.updateListener.of((u) => {
  for (const b of u.view.dom.querySelectorAll(':scope > .cm-panels .cm-dialog button[aria-label]:not([data-tip])')) b.setAttribute('data-tip', b.getAttribute('aria-label')!);
});

export function CodeEditor({ text, lang, label, onChange, autoFocus, class: className }: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const report = useRef(onChange);
  report.current = onChange;
  const editing = !!onChange;
  const words = phrases();
  // The app's language and the name the words and the text were last given in
  const named = useRef({ ui: getLang(), label });
  const [lines, setLines] = useState(0);
  const [wrap, setWrap] = useState(wrapping);

  // Drawn with the rest of what shows, so nothing moves a frame later. Made once: what changes later reaches it through
  // the effects below
  useLayoutEffect(() => {
    const state = EditorState.create({
      doc: text,
      extensions: [
        common,
        slots.language.of([]),
        slots.words.of(EditorState.phrases.of(words)),
        slots.label.of(contentAttributes(label, editing)),
        slots.wrap.of(wrapLines(wrap)),
        searchBox(editing),
        namedPanelButtons,
        EditorView.updateListener.of((u) => u.docChanged && setLines(u.state.doc.lines)),
        editing
          ? [
              filling,
              highlightActiveLine(),
              history(),
              dropCursor(),
              indentOnInput(),
              bracketMatching(),
              highlightSelectionMatches(),
              keymap.of([...defaultKeymap, ...searchKeymap, ...historyKeymap]),
              EditorView.updateListener.of((u) => {
                if (u.docChanged) report.current?.(!u.state.doc.eq(state.doc), () => u.state.doc.toString());
              })
            ]
          : [EditorState.readOnly.of(true), EditorView.editable.of(false), keymap.of([...defaultKeymap, ...searchKeymap])]
      ]
    });
    const v = new EditorView({ state, parent: host.current! });
    view.current = v;
    setLines(state.doc.lines);
    if (autoFocus) v.focus();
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
    };
    // oxlint-disable-next-line react/exhaustive-deps -- made once (above)
  }, []);

  // A newer text replaces the one read (an edit goes on from the text it started from)
  const shown = useRef(text);
  useLayoutEffect(() => {
    const v = view.current;
    if (!v || editing || shown.current === text) return;
    shown.current = text;
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
  }, [text, editing]);

  useEffect(() => {
    let alive = true;
    loadLanguage(lang)?.then(
      (support) => alive && view.current?.dispatch({ effects: slots.language.reconfigure(support) }),
      (e) => console.warn('Could not load the language of the code editor', e)
    );
    return () => {
      alive = false;
    };
  }, [lang]);

  // The words follow the app's language, and the name what shows it gives
  const ui = getLang();
  useEffect(() => {
    const v = view.current;
    if (!v || (named.current.ui === ui && named.current.label === label)) return;
    named.current = { ui, label };
    v.dispatch({ effects: [slots.words.reconfigure(EditorState.phrases.of(words)), slots.label.reconfigure(contentAttributes(label, editing))] });
    // oxlint-disable-next-line react/exhaustive-deps -- the words are made anew on each render, in the language ui names
  }, [ui, label]);

  const toggleWrap = () => {
    wrapping = !wrap;
    setWrap(wrapping);
    view.current?.dispatch({ effects: slots.wrap.reconfigure(wrapLines(wrapping)) });
  };
  const run = (f: (v: EditorView) => unknown) => () => view.current && f(view.current);
  return (
    // Framed as the chat's code blocks are: what the text is, and what can be done with all of it, above it
    <div class={cx('flex min-w-0 flex-col overflow-clip rounded-xl border border-line bg-sunken', editing && 'transition focus-within:border-line-strong', className)}>
      <div class="flex h-9 shrink-0 items-center gap-1 bg-glass pr-1 pl-3 text-xs text-muted print:hidden">
        <span class="truncate text-ink">{languageName(lang) ?? t('editor.plainText')}</span>
        <span aria-hidden="true">·</span>
        <span class="mr-auto shrink-0 tabular-nums">{lines === 1 ? t('editor.oneLine') : t('editor.lines', { n: formatNumber(lines) })}</span>
        <IconButton class="shrink-0 p-1.5! text-muted hover:text-ink aria-pressed:bg-accent-soft aria-pressed:text-ink-strong" label={t('editor.wrap')} aria-pressed={wrap} onClick={toggleWrap}>
          <Icon name="wrap" />
        </IconButton>
        <IconButton class="shrink-0 p-1.5! text-muted hover:text-ink" label={t('editor.search')} onClick={run(openSearchPanel)}>
          <Icon name="search" />
        </IconButton>
        <IconButton class="shrink-0 p-1.5! text-muted hover:text-ink" label={t('editor.copy')} onClick={run((v) => copyText(v.state.doc.toString()))}>
          <Icon name="copy" />
        </IconButton>
      </div>
      <div ref={host} class={cx('min-w-0', editing && 'min-h-0 flex-1')} />
    </div>
  );
}
