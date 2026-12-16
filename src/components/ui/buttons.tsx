import type { ButtonHTMLAttributes } from 'preact';
import { cx } from './cx';

/** The button's attributes with a plain string class (not a signal), so cx can take it */
type ButtonAttrs = ButtonHTMLAttributes<HTMLButtonElement> & { class?: string };
type ButtonProps = ButtonAttrs & {
  variant?: 'primary' | 'ghost' | 'outline' | 'danger' | 'remove';
  /** dense: a tool workspace's (the scene editor's): 28 px high on a fine pointer, 40 on a coarse one */
  size?: 'default' | 'dense';
  /** In the dense size, as wide as high (an icon alone); IconButton sets it */
  square?: boolean;
};

/** title on the shared controls (Button, Chip, Select) becomes the app's tooltip (components/tooltip.ts), not the browser's */
export function Button({ variant = 'ghost', size = 'default', square, class: className, children, title, ...rest }: ButtonProps) {
  // primary: the one main action of a view; outline = secondary (glass); ghost: toolbar / icon buttons;
  // danger: a destructive action with a label (with the trash icon); remove: an icon-only delete, red only under the pointer
  const base =
    'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] text-sm font-medium transition duration-200 active:scale-[.97] disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100';
  const v = {
    primary: 'bg-accent text-accent-ink hover:opacity-90',
    ghost: 'text-ink hover:bg-glass-strong',
    outline: 'border border-line bg-glass hover:border-line-strong hover:bg-glass-strong',
    danger: 'bg-danger-soft text-danger border border-danger/40 hover:bg-danger/20',
    remove: 'text-ink hover:bg-danger-soft hover:text-danger'
  }[variant];
  const small = variant === 'ghost' || variant === 'remove';
  const space =
    size === 'dense'
      ? square
        ? 'size-7 pointer-coarse:size-10'
        : 'h-7 px-2.5 text-[13px] pointer-coarse:h-10 pointer-coarse:px-3.5'
      : small
        ? 'px-2 py-1.5'
        : 'px-3.5 py-2';
  return (
    <button type="button" class={cx(base, v, space, className)} data-tip={title} {...rest}>
      {children}
    </button>
  );
}

/**
 * A button that shows only an icon. `label` is its accessible name and its tooltip, so neither can be forgotten;
 * pass `title` only when the tooltip should say more than the name.
 */
export function IconButton({ label, ...rest }: Omit<ButtonProps, 'aria-label' | 'square'> & { label: string }) {
  return <Button aria-label={label} square {...rest} />;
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
