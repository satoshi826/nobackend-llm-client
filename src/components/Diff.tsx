// The lines a text gains and loses, and a field's old and new value (reviewing a change before it is saved)
import { useMemo } from 'preact/hooks';
import { lineDiff } from '../lib/diff';
import { cx } from './ui';
import { t } from './messages';

export function Diff({ before, after }: { before: string; after: string }) {
  const lines = useMemo(() => lineDiff(before, after), [before, after]);
  const changed = lines.some((l) => l.type !== 'same');
  if (!changed) return <p class="text-xs text-muted">{t('diff.noChange')}</p>;
  return (
    <pre tabIndex={0} role="region" class="max-h-72 overflow-auto rounded-lg border border-line bg-glass p-2 font-mono text-xs leading-5" aria-label={t('diff.label')}>
      {lines.map((l, i) => (
        <div
          key={i}
          class={cx(
            'whitespace-pre-wrap',
            l.type === 'add' && 'bg-ok-soft text-ok',
            l.type === 'del' && 'bg-danger-soft text-danger line-through decoration-rose-400/60'
          )}
        >
          {l.type === 'add' ? '+ ' : l.type === 'del' ? '- ' : '  '}
          {l.text || ' '}
        </div>
      ))}
    </pre>
  );
}

/** A field's value before (struck out) and after, under its name; a new one shows its value only */
export function FieldChange({ label, before, after }: { label: string; before?: string; after: string }) {
  return (
    <div class="text-xs">
      <div class="text-muted">{label}</div>
      {before !== undefined && <div class="whitespace-pre-wrap text-danger line-through">{before}</div>}
      <div class="whitespace-pre-wrap text-ok">{after}</div>
    </div>
  );
}
