// The code editor's search box, in place of CodeMirror's search panel: one line floating at the top right of the
// text, with the match case / whole word / regular expression toggles in its field, where the current match is among
// how many, and the steps to the previous and next. An editor also replaces, in a row under it opened on demand
import { render } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { signal, type Signal } from '@preact/signals';
import { EditorView, runScopeHandlers, type Panel } from '@codemirror/view';
import type { EditorState, Extension, Text } from '@codemirror/state';
import { SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, replaceAll, replaceNext, search, searchPanelOpen, setSearchQuery } from '@codemirror/search';
import { formatNumber } from '../../lib/i18n';
import { Button, Chevron, Icon, IconButton, cx } from '../ui';
import { t } from './messages';

/** Matches are counted up to this many: past it, the count says "1000+" */
const COUNT_MAX = 1000;
/** How long typing pauses before the text is searched: searching a long text on every key would hold up the typing */
const TYPING_MS = 150;
/** How much of the top of the text the box covers (with the room around it) */
const BOX_HEIGHT = 52;

/** How much of the text is searched at a time; the page goes on between the parts once a frame's time is spent */
const PART = 50_000;

interface Range {
  from: number;
  to: number;
}

/** A query's matches in a text, up to COUNT_MAX (`more` when there are others past them); `done` once all are found */
export interface Matches {
  doc: Text;
  query: SearchQuery;
  at: Range[];
  more: boolean;
  done: boolean;
}

/**
 * Finds a query's matches a part of the text at a time, so that searching a long text does not hold up the page (plain
 * text takes CodeMirror a second over 2,000,000 characters on a slow phone). `report` gets those found so far, until
 * done; the function returned stops the search
 */
export function scanMatches(state: EditorState, query: SearchQuery, report: (m: Matches) => void): () => void {
  const { doc } = state;
  const at: Range[] = [];
  // CodeMirror matches a regular expression within a line unless it can match a line break: such parts end at a line's
  // end (or take the whole text). A match of plain text is no longer than its query unfolded: a part is searched that
  // much past its end for a match that starts in it
  const lineBreaks = query.regexp && /\\[sWDnr]|\n|\r|\[\^/.test(query.search);
  const past = query.search.length * 4;
  let pos = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = (more: boolean) => report({ doc, query, at, more, done: true });
  const step = () => {
    const until = performance.now() + 8;
    for (;;) {
      const end = Math.min(doc.length, pos + PART);
      const to = !query.regexp ? end : lineBreaks ? doc.length : doc.lineAt(end).to;
      const last = to === doc.length;
      const cursor = query.getCursor(state, pos, query.regexp ? to : Math.min(doc.length, to + past));
      let next = query.regexp ? to + 1 : to;
      for (let r = cursor.next(); !r.done; r = cursor.next()) {
        if (!last && r.value.from >= to) break;
        if (at.length === COUNT_MAX) return done(true);
        at.push({ from: r.value.from, to: r.value.to });
        next = Math.max(next, r.value.to);
      }
      if (last) return done(false);
      pos = next;
      if (performance.now() > until) break;
    }
    report({ doc, query, at: [...at], more: false, done: false });
    timer = setTimeout(step);
  };
  step();
  return () => clearTimeout(timer);
}

/** Selects a match and scrolls it into the middle of the view */
function select(view: EditorView, { from, to }: Range) {
  view.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { y: 'center' }), userEvent: 'select.search' });
}

/** What the count says: which match is selected, among how many; '' for no query, one that is not valid, or until all are found */
function countText(matches: Matches | null, state: EditorState): string {
  if (!matches?.done) return '';
  if (!matches.at.length) return t('editor.none');
  const { from, to } = state.selection.main;
  const i = matches.at.findIndex((m) => m.from === from && m.to === to);
  const total = matches.more ? t('editor.many', { n: formatNumber(COUNT_MAX) }) : formatNumber(matches.at.length);
  return t('editor.at', { current: i < 0 ? '–' : formatNumber(i + 1), total });
}

/**
 * A toggle inside the field: its mark shown (drawn by CSS, so that it is not read as part of its name), its name said
 * and in the tooltip
 */
function Toggle({ on, label, mark, class: className, onToggle }: { on: boolean; label: string; mark: string; class?: string; onToggle(): void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      data-tip={label}
      data-mark={mark}
      class={cx(
        'grid h-6 min-w-6 shrink-0 place-items-center rounded-md px-1 font-mono text-xs transition duration-200 before:content-[attr(data-mark)] active:scale-[.97]',
        on ? 'bg-accent-soft text-ink-strong' : 'text-muted hover:bg-glass-strong hover:text-ink',
        className
      )}
      onClick={onToggle}
    />
  );
}

/** A step to the previous or next match */
function Step({ label, icon, onPress }: { label: string; icon: 'arrow-up' | 'arrow-down'; onPress(): void }) {
  return (
    <IconButton class="shrink-0 p-1!" label={label} onClick={onPress}>
      <Icon name={icon} class="size-4" />
    </IconButton>
  );
}

const FIELD = 'flex min-w-0 flex-1 items-center gap-0.5 rounded-lg border border-line bg-sunken pr-0.5 transition hover:border-line-strong focus-within:border-line-strong';
const INPUT = 'h-7 min-w-0 flex-1 bg-transparent px-2 text-sm text-ink outline-none placeholder:text-faint';

/** A change of the editor the box follows: how many there have been, and whether it changed the query or the text */
interface Change {
  n: number;
  query: boolean;
  doc: boolean;
}

function SearchBox({ view, editing, changed }: { view: EditorView; editing: boolean; changed: Signal<Change> }) {
  // Drawn again on each change of the editor that matters to it (the query, the text, the selection)
  const { n, query: typed, doc } = changed.value;
  const q = getSearchQuery(view.state);
  const [replacing, setReplacing] = useState(false);
  const replaceField = useRef<HTMLInputElement>(null);
  // Opened, the replace field takes the keyboard (before the next key comes)
  useLayoutEffect(() => {
    if (replacing) replaceField.current?.focus();
  }, [replacing]);
  // The matches of the query, in the text, last searched for
  const [matches, setMatches] = useState<Matches | null>(null);
  const scan = useRef<{ doc: Text; query: SearchQuery; stop(): void } | null>(null);
  useEffect(() => () => scan.current?.stop(), []);
  const set = (o: Partial<{ search: string; caseSensitive: boolean; wholeWord: boolean; regexp: boolean; replace: string }>) =>
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: q.search, caseSensitive: q.caseSensitive, wholeWord: q.wholeWord, regexp: q.regexp, replace: q.replace, ...o })) });

  // Once typing (in the field or the text) pauses, the text is searched again; a new query selects its first match from
  // the selection on, wrapping round to the top, as a browser's find does
  useEffect(() => {
    const timer = setTimeout(
      () => {
        const { state } = view;
        const query = getSearchQuery(state);
        if (scan.current?.doc === state.doc && scan.current.query.eq(query)) return;
        scan.current?.stop();
        scan.current = null;
        setMatches(null);
        if (!query.search || !query.valid) return;
        const { from, to } = state.selection.main;
        let pick = typed;
        const stop = scanMatches(state, query, (m) => {
          setMatches(m);
          if (!pick) return;
          const first = m.at.find((r) => r.from >= from) ?? (m.done && !m.more ? m.at[0] : undefined);
          if (first) {
            pick = false;
            if (first.from !== from || first.to !== to) select(view, first);
          } else if (m.done) {
            // Past the matches counted: found from the selection on
            pick = false;
            const r = query.getCursor(state, from).next();
            if (!r.done) select(view, r.value);
          }
        });
        scan.current = { doc: state.doc, query, stop };
      },
      typed || doc ? TYPING_MS : 0
    );
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-deps -- n counts the changes of the editor, which hold everything read here
  }, [n]);

  const keys = (e: KeyboardEvent, enter: (v: EditorView) => boolean) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') enter(view);
    // The search's keys (Mod-f, Mod-g, F3...) work here as in the text
    else if (!runScopeHandlers(view, e, 'search-panel')) return;
    e.preventDefault();
  };
  const invalid = !!q.search && !q.valid;
  return (
    // A button pressed with a pointer leaves the keyboard in the field it was in (Safari would leave it nowhere, and Esc
    // would then close what the editor is in, not the box)
    <div
      role="search"
      aria-label={t('editor.search')}
      class="panel rounded-xl p-1 font-sans"
      onMouseDown={(e) => (e.target as Element).closest('button') && e.preventDefault()}
    >
      <div class="flex items-center gap-0.5">
        <div class={cx(FIELD, invalid && 'border-danger/60')}>
          <input
            main-field="true"
            class={INPUT}
            value={q.search}
            placeholder={t('editor.find')}
            aria-label={t('editor.find')}
            aria-invalid={invalid || undefined}
            onInput={(e) => set({ search: (e.target as HTMLInputElement).value })}
            onKeyDown={(e) => keys(e, e.shiftKey ? findPrevious : findNext)}
          />
          <Toggle on={q.caseSensitive} label={t('editor.matchCase')} mark="Aa" onToggle={() => set({ caseSensitive: !q.caseSensitive })} />
          <Toggle on={q.wholeWord} label={t('editor.wholeWord')} mark="ab" class="before:underline before:underline-offset-2" onToggle={() => set({ wholeWord: !q.wholeWord })} />
          <Toggle on={q.regexp} label={t('editor.regexp')} mark=".*" onToggle={() => set({ regexp: !q.regexp })} />
        </div>
        <span class="min-w-10 shrink-0 px-1 text-center text-xs whitespace-nowrap text-muted tabular-nums">{invalid ? '' : countText(matches, view.state)}</span>
        <Step label={t('editor.previous')} icon="arrow-up" onPress={() => findPrevious(view)} />
        <Step label={t('editor.next')} icon="arrow-down" onPress={() => findNext(view)} />
        {editing && (
          <IconButton class="shrink-0 p-1!" label={t('editor.showReplace')} aria-expanded={replacing} onClick={() => setReplacing(!replacing)}>
            <Chevron open={replacing} class="size-4 text-muted" />
          </IconButton>
        )}
        <IconButton class="shrink-0 p-1!" label={t('editor.close')} onClick={() => closeSearchPanel(view)}>
          <Icon name="x" class="size-4" />
        </IconButton>
      </div>
      {invalid && (
        <p role="status" class="px-2 pt-1 text-xs text-danger">
          {t('editor.invalidRegexp')}
        </p>
      )}
      {editing && replacing && (
        <div class="mt-1 flex items-center gap-1">
          <div class={FIELD}>
            <input
              ref={replaceField}
              class={INPUT}
              value={q.replace}
              placeholder={t('editor.replaceWith')}
              aria-label={t('editor.replaceWith')}
              onInput={(e) => set({ replace: (e.target as HTMLInputElement).value })}
              onKeyDown={(e) => keys(e, replaceNext)}
            />
          </div>
          <Button variant="outline" class="shrink-0 px-2! py-1! text-xs" onClick={() => replaceNext(view)}>
            {t('editor.replaceOne')}
          </Button>
          <Button variant="outline" class="shrink-0 px-2! py-1! text-xs" onClick={() => replaceAll(view)}>
            {t('editor.replaceAll')}
          </Button>
        </div>
      )}
    </div>
  );
}

/** The search, with the box as its panel. A match a step reveals stands clear of the box */
export function searchBox(editing: boolean): Extension {
  return [
    search({
      top: true,
      createPanel: (view): Panel => {
        const changed = signal<Change>({ n: 0, query: false, doc: false });
        const dom = document.createElement('div');
        dom.className = 'cm-find';
        render(<SearchBox view={view} editing={editing} changed={changed} />, dom);
        return {
          dom,
          top: true,
          mount() {
            const field = dom.querySelector<HTMLInputElement>('[main-field]')!;
            field.focus();
            field.select();
          },
          update(u) {
            const query = u.transactions.some((tr) => tr.effects.some((e) => e.is(setSearchQuery)));
            if (query || u.docChanged || u.selectionSet) changed.value = { n: changed.value.n + 1, query, doc: u.docChanged };
          },
          destroy() {
            render(null, dom);
          }
        };
      }
    }),
    EditorView.scrollMargins.of((view) => (searchPanelOpen(view.state) ? { top: BOX_HEIGHT } : null))
  ];
}
