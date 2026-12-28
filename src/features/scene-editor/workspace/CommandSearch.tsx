// The command search (⌘K): every command that can run now, every settings row and every panel, found by their names
// as typed (kana as either script). Enter runs the chosen one; a settings row opens its panel and takes the focus there.
import { useState } from 'preact/hooks';
import { touchDevice } from '../../../components/device';
import { cx, Modal, SearchField } from '../../../components/ui';
import type { Command, Editor, IconSpec } from '../core/editor';
import { keyLabel } from '../core/keys';
import { t } from '../texts';
import { CommandIcon } from './parts';

type Result =
  | { kind: 'command'; command: Command; title: string }
  | { kind: 'field'; panel: string; field: string; title: string; where: string; icon: IconSpec }
  | { kind: 'panel'; panel: string; title: string; icon: IconSpec };

/** Text as it is matched: one width, one case, hiragana for katakana */
const folded = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/** What the query finds, commands first, then panels and rows; within each, those whose name starts with it first */
function search(editor: Editor, query: string): Result[] {
  const all: Result[] = [
    ...editor.commands.filter((c) => editor.can(c)).map((c): Result => ({ kind: 'command', command: c, title: c.title() })),
    ...editor.panels.map((p): Result => ({ kind: 'panel', panel: p.id, title: p.title(), icon: p.icon })),
    ...editor.panels.flatMap((p) => (p.fields?.() ?? []).map((f): Result => ({ kind: 'field', panel: p.id, field: f.field, title: f.title, where: p.title(), icon: p.icon })))
  ];
  const words = folded(query).split(/\s+/).filter(Boolean);
  if (!words.length) return all.filter((r) => r.kind === 'command' && !r.command.typed);
  const order = { command: 0, panel: 1, field: 2 };
  return all
    .map((r) => ({ r, name: folded(r.title), text: folded(`${r.title} ${r.kind === 'field' ? r.where : ''} ${r.kind === 'command' ? r.command.id : ''}`) }))
    .filter((x) => words.every((w) => x.text.includes(w)))
    .sort((a, b) => order[a.r.kind] - order[b.r.kind] || Number(!a.name.startsWith(words[0] ?? '')) - Number(!b.name.startsWith(words[0] ?? '')))
    .map((x) => x.r);
}

/** Opens a panel at a row: the dock opens, what folds the row opens, and the row's control takes the focus */
function reveal(editor: Editor, panel: string, field?: string): void {
  editor.panel.value = panel;
  editor.dockOpen.value = true;
  if (!field) return;
  editor.reveal.value = field;
  // After the panel is drawn and what folded the row has opened
  setTimeout(() => {
    const row = document.querySelector(`[data-field="${CSS.escape(field)}"]`);
    if (!(row instanceof HTMLElement)) return;
    row.scrollIntoView({ block: 'nearest' });
    // The row's control column (PropRow: its name, then its control)
    const control = row.lastElementChild?.querySelector('[role="slider"], input, select, button, [role="tab"]');
    if (control instanceof HTMLElement) control.focus();
    editor.reveal.value = null;
  }, 320);
}

export function CommandSearch({ editor }: { editor: Editor }) {
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const results = search(editor, query).slice(0, 40);
  const close = () => (editor.searching.value = false);
  const choose = (r: Result | undefined) => {
    if (!r) return;
    close();
    if (r.kind === 'command') editor.run(r.command);
    else reveal(editor, r.panel, r.kind === 'field' ? r.field : undefined);
  };
  return (
    <Modal title={t('search.title')} onClose={close} bare>
      <div
        class="flex min-h-0 flex-col"
        onKeyDown={(e) => {
          const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
          if (by !== undefined) {
            e.preventDefault();
            setAt((i) => Math.min(Math.max(i + by, 0), results.length - 1));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            choose(results[at]);
          }
        }}
      >
        <div class="border-b border-line p-3">
          <SearchField
            autoFocus={!touchDevice}
            value={query}
            label={t('search.title')}
            placeholder={t('search.placeholder')}
            onInput={(v) => {
              setQuery(v);
              setAt(0);
            }}
          />
        </div>
        <ul class="scroll-thin max-h-[min(24rem,60dvh)] overflow-y-auto p-1.5" aria-label={t('search.results')}>
          {results.length === 0 && <li class="px-3 py-6 text-center text-sm text-muted">{t('search.none')}</li>}
          {results.map((r, i) => (
            <li key={r.kind === 'field' ? `${r.panel}/${r.field}` : r.kind === 'panel' ? `panel/${r.panel}` : r.command.id}>
              <button
                type="button"
                aria-current={i === at ? 'true' : undefined}
                class={cx('flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm text-ink transition-colors duration-200 hover:bg-glass-strong', i === at && 'bg-accent-soft text-ink-strong')}
                onClick={() => choose(r)}
              >
                <CommandIcon icon={r.kind === 'command' ? r.command.icon : r.icon} class="size-4 shrink-0 text-muted" />
                <span class="min-w-0 flex-1 truncate">{r.title}</span>
                {r.kind === 'field' && <span class="shrink-0 text-xs text-faint">{r.where}</span>}
                {r.kind === 'panel' && <span class="shrink-0 text-xs text-faint">{t('search.panel')}</span>}
                {r.kind === 'command' && r.command.keys?.[0] && <kbd class="shrink-0 font-sans text-[11px] text-faint">{keyLabel(r.command.keys[0])}</kbd>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
