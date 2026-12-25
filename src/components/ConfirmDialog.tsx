// In-app confirmation dialog used instead of the browser's native confirm()/alert(), also for what the app only says
// (state/tell.ts): closed with one button
import { computed, signal } from '@preact/signals';
import { useRef } from 'preact/hooks';
import { Button, Checkbox, cx, Icon, TextField } from './ui';
import { useDialog, useLayerMotion } from './dialog';
import { closeTold, told } from '../state/tell';
import { t } from './messages';

interface ConfirmOptions {
  title: string;
  message: string;
  /** The button's text, saying what it does (削除, すべて削除してやり直す) */
  confirmLabel: string;
  danger?: boolean;
  /** Can only be executed when the typed input matches (guards against mistakes on irreversible actions) */
  requireText?: string;
  /** An unchecked box that widens the action (e.g. also delete what was made in it), with a line under it */
  check?: { label: string; desc?: string };
}

/** Confirmed (with the box's state), or null when cancelled */
type Answer = { checked: boolean } | null;
/** says: there is nothing to cancel */
type Question = ConfirmOptions & { says?: boolean; resolve(a: Answer): void };
const state = signal<Question | null>(null);
/**
 * What is typed in the confirmation field, and whether the box is ticked: emptied as a question is asked, not by an
 * effect of the dialog, which runs after the next paint and would wipe what was typed before it
 */
const typed = signal('');
const checked = signal(false);

/** Ask; resolves to null when cancelled, else whether the box (check) was ticked */
export function askConfirmWithCheck(opts: ConfirmOptions): Promise<Answer> {
  // Treat any dialog that is already open as cancelled
  state.value?.resolve(null);
  typed.value = '';
  checked.value = false;
  return new Promise((resolve) => {
    state.value = { ...opts, resolve };
  });
}

export const askConfirm = (opts: ConfirmOptions): Promise<boolean> => askConfirmWithCheck(opts).then((a) => !!a);

/** The question asked, else what the app says */
const shown = computed((): Question | null => state.value ?? (told.value && { ...told.value, confirmLabel: t('ui.close'), says: true, resolve: closeTold }));

function close(a: Answer) {
  const cur = shown.value;
  state.value = null;
  cur?.resolve(a);
}

export function ConfirmDialog() {
  const s = shown.value;
  return s ? <Confirm s={s} /> : null;
}

/** The question asked: drawn as it is asked, removed as it is answered (another asked meanwhile takes its place) */
function Confirm({ s }: { s: Question }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  // Focus starts on "Cancel" (or the confirmation input); Esc cancels
  useDialog(dialogRef, { onClose: () => close(null) });
  const motion = useLayerMotion(dialogRef, 'dialog');
  const canConfirm = !s.requireText || typed.value.trim() === s.requireText;

  return (
    <div class="backdrop fixed inset-0 z-[60] flex items-center justify-center p-4" onMouseDown={(e) => e.target === e.currentTarget && close(null)}>
      <div ref={dialogRef} role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-msg" class={cx('frosted w-full max-w-sm rounded-[22px] p-5', motion)}>
        <div class="flex items-start gap-3">
          {s.danger && (
            <div class="grid size-9 shrink-0 place-items-center rounded-full bg-danger-soft text-danger">
              <Icon name="trash" />
            </div>
          )}
          <div class="min-w-0">
            <h2 id="confirm-title" class="font-semibold">
              {s.title}
            </h2>
            <p id="confirm-msg" class="mt-1 text-sm break-words whitespace-pre-wrap text-muted">
              {s.message}
            </p>
          </div>
        </div>
        {s.requireText && (
          <label class="mt-4 block text-sm">
            {t('confirm.typeToConfirm', { text: s.requireText })}
            <TextField
              data-autofocus
              value={typed.value}
              onInput={(e) => (typed.value = e.currentTarget.value)}
              onKeyDown={(e) => e.key === 'Enter' && canConfirm && close({ checked: checked.value })}
              class="mt-1 block w-full"
            />
          </label>
        )}
        {s.check && (
          <Checkbox checked={checked.value} onChange={(v) => (checked.value = v)} class="mt-4 text-sm">
            <span>
              {s.check.label}
              {s.check.desc && <span class="block text-xs text-muted">{s.check.desc}</span>}
            </span>
          </Checkbox>
        )}
        <div class="mt-5 flex justify-end gap-2">
          {!s.says && (
            <Button variant="outline" onClick={() => close(null)} {...(s.requireText ? {} : { 'data-autofocus': true })}>
              {t('confirm.cancel')}
            </Button>
          )}
          <Button variant={s.danger ? 'danger' : 'primary'} {...(s.says ? { 'data-autofocus': true } : {})} disabled={!canConfirm} onClick={() => close({ checked: checked.value })}>
            {!s.says && <Icon name={s.danger ? 'trash' : 'check'} />}
            {s.confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
