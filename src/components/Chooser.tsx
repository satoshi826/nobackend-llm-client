// A chooser over the screen, for one thing among many (a conversation to send files to, a chat's working folder): its
// title, a search field, then the rows its caller gives for what is searched. It is a dialog: Tab stays inside, Esc and
// its close button change nothing, and the focus goes back to what opened it
import type { ComponentChildren } from 'preact';
import { createPortal } from 'preact/compat';
import { useState } from 'preact/hooks';
import { Icon, Modal, SearchField, cx, type IconName } from './ui';

/** rows: what the chooser lists for the text searched (ChooserRow items, and what follows them) */
export function Chooser({ title, search, onClose, rows }: { title: string; search: { label: string; placeholder: string }; onClose(): void; rows(query: string): ComponentChildren }) {
  const [q, setQ] = useState('');
  return createPortal(
    <Modal fixed title={title} onClose={onClose}>
      <SearchField class="mb-3" placeholder={search.placeholder} label={search.label} value={q} onInput={setQ} />
      {rows(q)}
    </Modal>,
    document.body
  );
}

/** The list of a chooser's rows */
export const ChooserList = ({ children }: { children: ComponentChildren }) => <ul class="space-y-1">{children}</ul>;

export const CHOOSER_ROW = 'flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-glass';

/** One row of a chooser: pressing it is the choice. sub: a second line (a match); end: what stands at its right (a time) */
export function ChooserRow({ icon, iconClass, label, sub, end, onPick }: { icon: IconName; iconClass?: string; label: string; sub?: string; end?: string; onPick(): void }) {
  return (
    <li>
      <button type="button" class={CHOOSER_ROW} onClick={onPick}>
        <Icon name={icon} class={cx('size-4 shrink-0', iconClass ?? 'text-muted')} />
        <span class="min-w-0 flex-1">
          <span class="block truncate">{label}</span>
          {sub && <span class="block truncate text-xs text-muted">{sub}</span>}
        </span>
        {end && <span class="shrink-0 text-xs text-muted tabular-nums">{end}</span>}
      </button>
    </li>
  );
}
