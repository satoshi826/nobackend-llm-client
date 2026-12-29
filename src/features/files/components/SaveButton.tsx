// Saving a file edited in the preview or the pane: its button in the bar, and the keys
import { useEffect, useRef } from 'preact/hooks';
import { Button, Icon, Spinner } from '../../../components/ui';
import { t } from '../messages';

/** The keys that save, as the button's tooltip names them */
const KEYS = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘S' : 'Ctrl+S';

export function SaveButton({ saving, disabled, onSave }: { saving: boolean; disabled?: boolean; onSave(): void }) {
  return (
    <Button variant="primary" class="py-1.5! text-sm" disabled={disabled} aria-label={t('save')} title={t('file.saveTitle', { keys: KEYS })} onClick={onSave}>
      {saving ? <Spinner class="size-4" /> : <Icon name="check" />}
      {/* On a phone the icon alone, so the file's name keeps its room */}
      <span class="hidden sm:inline">{t('save')}</span>
    </Button>
  );
}

/** ⌘S / Ctrl+S saves while the file is shown, and never asks the browser to save the page */
export function useSaveKeys(save: () => void) {
  const now = useRef(save);
  now.current = save;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key.toLowerCase() !== 's' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      e.preventDefault();
      now.current();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
}
