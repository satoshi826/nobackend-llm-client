// A command as a button or a menu item: its name, icon and shortcut come from the command, so every place that runs
// it says the same
import type { JSX } from 'preact';
import { MenuItem } from '../../../components/menu';
import { Button, cx, Icon, IconButton, IconPath } from '../../../components/ui';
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
