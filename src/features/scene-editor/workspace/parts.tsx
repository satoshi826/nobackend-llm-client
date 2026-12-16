// A command as a button or a menu item: its name, icon and shortcut come from the command, so every place that runs
// it says the same
import type { ComponentChildren, JSX } from 'preact';
import { useRef } from 'preact/hooks';
import { MenuItem } from '../../../components/menu';
import { Button, cx, Icon, IconButton, IconPath, useSelectedBox } from '../../../components/ui';
import type { TrackTarget } from '../../../lib/scene/model';
import type { Command, Editor, IconSpec } from '../core/editor';
import { keyLabel } from '../core/keys';

export function CommandIcon({ icon, class: className }: { icon: IconSpec | undefined; class?: string }): JSX.Element | null {
  if (!icon) return null;
  return typeof icon === 'string' ? <Icon name={icon} class={className} /> : <IconPath d={icon.d} class={className} />;
}

/** A command's name with its shortcut, for its tooltip */
export const tipOf = (c: Command): string => (c.keys?.[0] ? `${c.title()}  ${keyLabel(c.keys[0])}` : c.title());

function command(editor: Editor, id: string): Command {
  const c = editor.command(id);
  if (!c) throw new Error(`No command ${id}`);
  return c;
}

/** A command as a labelled button (dense) */
export function CommandButton({ editor, id, variant = 'outline', class: className }: { editor: Editor; id: string; variant?: 'outline' | 'primary' | 'danger' | 'ghost'; class?: string }) {
  const c = command(editor, id);
  const on = c.on?.(editor);
  return (
    <Button size="dense" variant={variant} class={cx(on && 'border-line-strong bg-accent-soft', className)} aria-pressed={on} disabled={!editor.can(c)} title={c.keys ? tipOf(c) : undefined} onClick={() => editor.run(c)}>
      <CommandIcon icon={c.icon} class="size-3.5" />
      {c.title()}
    </Button>
  );
}

/** A command as an icon alone (dense); its name and shortcut show in its tooltip */
export function CommandIconButton({ editor, id, class: className }: { editor: Editor; id: string; class?: string }) {
  const c = command(editor, id);
  const on = c.on?.(editor);
  return (
    <IconButton size="dense" label={c.title()} title={tipOf(c)} aria-pressed={on} class={cx(on && 'bg-accent-soft text-ink-strong', className)} disabled={!editor.can(c)} onClick={() => editor.run(c)}>
      <CommandIcon icon={c.icon} />
    </IconButton>
  );
}

/** A command as an item of a menu, its shortcut at the right (a menu lists only the commands that can run) */
export function CommandItem({ editor, command: c, onDone }: { editor: Editor; command: Command; onDone: () => void }) {
  return (
    <MenuItem
      icon={<CommandIcon icon={c.icon} class="mt-0.5 size-4 shrink-0 text-muted" />}
      onSelect={() => {
        onDone();
        editor.run(c);
      }}
    >
      <span class="flex items-center gap-4">
        <span class="flex-1">{c.title()}</span>
        {c.keys?.[0] && <kbd class="font-sans text-[11px] text-faint">{keyLabel(c.keys[0])}</kbd>}
      </span>
    </MenuItem>
  );
}

export interface BarItem {
  id: string;
  label: string;
  icon: IconSpec;
  /** The tooltip, when it says more than the label (a shortcut) */
  tip?: string;
}

/**
 * A choice made by icons (the tools, the panels): each an icon button named by its label, which its tooltip shows;
 * the chosen one is marked (`aria-current`) by a background that slides to it.
 */
export function IconBar({ items, current, onPick, label, vertical, class: className, children }: { items: BarItem[]; current: string | null; onPick: (id: string) => void; label: string; vertical?: boolean; class?: string; children?: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null);
  const box = useSelectedBox(ref, '[aria-current="true"]');
  return (
    <div ref={ref} role="group" aria-label={label} class={cx('relative isolate flex items-center gap-0.5', vertical && 'flex-col', className)}>
      {box && (
        <span
          aria-hidden="true"
          class="absolute top-0 left-0 -z-10 rounded-[10px] border border-line bg-glass-strong transition-[translate] duration-(--swap) ease-(--ease-out) motion-reduce:transition-none"
          style={{ width: `${box.w}px`, height: `${box.h}px`, translate: `${box.x}px ${box.y}px` }}
        />
      )}
      {items.map((x) => (
        <IconButton key={x.id} size="dense" label={x.label} title={x.tip} aria-current={x.id === current ? 'true' : undefined} class={cx(x.id === current ? 'text-ink-strong hover:bg-transparent' : 'text-muted hover:text-ink')} onClick={() => onPick(x.id)}>
          <CommandIcon icon={x.icon} />
        </IconButton>
      ))}
      {children}
    </div>
  );
}

/** What the open mode shows beside a value (whether it has a key), if anything */
export function ModeMark({ editor, target }: { editor: Editor; target: TrackTarget }) {
  const Mark = editor.view?.mark;
  return Mark ? <Mark editor={editor} target={target} /> : null;
}

/** What a pane shows with nothing in it: its icon, one sentence, and the commands that would fill it */
export function Empty({ icon, children, actions }: { icon: IconSpec; children: ComponentChildren; actions?: ComponentChildren }) {
  return (
    <div class="flex flex-col items-center gap-2 px-6 py-8 text-center">
      <span class="grid size-9 place-items-center rounded-full border border-line text-faint">
        <CommandIcon icon={icon} />
      </span>
      <p class="max-w-56 text-xs text-muted">{children}</p>
      {actions && <div class="flex flex-wrap justify-center gap-1.5 pt-1">{actions}</div>}
    </div>
  );
}
