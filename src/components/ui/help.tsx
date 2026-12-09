import { useId } from 'preact/hooks';
import { t } from '../messages';
import { cx } from './cx';
import { Icon } from './icons';

/**
 * A help button beside a label: what is needed but long, or needed only once (how it works, why, edge cases), out
 * of the way. Its text shows in the app's tooltip on hover, on keyboard focus and on a press (a tap on phones), above
 * its setting's row (the nearest data-tip-around); screen readers read it as the button's description
 */
export function HelpTip({ label, text, class: className }: { label: string; text: string; class?: string }) {
  const id = useId();
  return (
    <>
      <button
        type="button"
        data-tip={text}
        data-tip-press
        aria-label={t('ui.help', { label })}
        aria-describedby={id}
        class={cx('-my-1 inline-flex size-6 shrink-0 items-center justify-center rounded-full align-middle text-faint transition duration-200 hover:bg-glass-strong hover:text-ink active:scale-[.97]', className)}
      >
        <Icon name="help" class="size-3.5" />
      </button>
      <span id={id} hidden>
        {text}
      </span>
    </>
  );
}
