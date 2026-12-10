import type { ButtonHTMLAttributes } from 'preact';
import { cx } from './cx';

/** The button's attributes with a plain string class (not a signal), so cx can take it */
type ButtonAttrs = ButtonHTMLAttributes<HTMLButtonElement> & { class?: string };
type ButtonProps = ButtonAttrs & { variant?: 'primary' | 'ghost' | 'outline' | 'danger' | 'remove' };

/** title on the shared controls (Button, Chip, Select) becomes the app's tooltip (components/tooltip.ts), not the browser's */
export function Button({ variant = 'ghost', class: className, children, title, ...rest }: ButtonProps) {
  // primary: the one main action of a view; outline = secondary (glass); ghost: toolbar / icon buttons;
  // danger: a destructive action with a label (with the trash icon); remove: an icon-only delete, red only under the pointer
  const base =
    'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] text-sm font-medium transition duration-200 active:scale-[.97] disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100';
  const v = {
    primary: 'bg-accent text-accent-ink hover:opacity-90 px-3.5 py-2',
    ghost: 'text-ink hover:bg-glass-strong px-2 py-1.5',
    outline: 'border border-line bg-glass hover:border-line-strong hover:bg-glass-strong px-3.5 py-2',
    danger: 'bg-danger-soft text-danger border border-danger/40 hover:bg-danger/20 px-3.5 py-2',
    remove: 'text-ink hover:bg-danger-soft hover:text-danger px-2 py-1.5'
  }[variant];
  return (
    <button type="button" class={cx(base, v, className)} data-tip={title} {...rest}>
      {children}
    </button>
  );
}

/**
 * A button that shows only an icon. `label` is its accessible name and its tooltip, so neither can be forgotten;
 * pass `title` only when the tooltip should say more than the name.
 */
export function IconButton({ label, ...rest }: Omit<ButtonProps, 'aria-label'> & { label: string }) {
  return <Button aria-label={label} {...rest} />;
}

/** Toggle chip / menu chip (pill). `on` marks a selected or active state */
export function Chip({ on, class: className, children, title, ...rest }: ButtonAttrs & { on?: boolean }) {
  return (
    <button
      type="button"
      data-tip={title}
      class={cx(
        'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[11px] font-medium transition duration-200 active:scale-[.97] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100',
        on ? 'border-transparent bg-accent-soft text-ink-strong' : 'border-line bg-glass text-muted hover:border-line-strong hover:text-ink',
        className
      )}
      {...rest}
    >
      {children}
    </button>
  );
}
