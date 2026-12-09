// The address of a connection on the user's machine (endpoints.ts loopback): typed here, kept only when it is a
// loopback one, and what the server answered at it (its model list, or why it could not be reached and how to fix it)
import { useId, useState } from 'preact/hooks';
import { formatNumber } from '../lib/i18n';
import type { AddressProblem } from '../lib/providers/loopback';
import { addressOf, setAddress } from '../state/addresses';
import { models, modelsStates, refreshModels } from '../state/models';
import { ErrorNotice } from './ErrorNotice';
import { Button, HelpTip, Spinner, TextField } from './ui';
import { t } from './messages';

const PROBLEMS: Record<AddressProblem, () => string> = {
  notUrl: () => t('address.notUrl'),
  notLoopback: () => t('address.notLoopback'),
  extras: () => t('address.extras')
};

/** connect: the step of adding the connection (its button connects, and what the server answers shows once added) */
export function AddressField({ id, connect, onSaved }: { id: string; connect?: boolean; onSaved?(): void }) {
  const field = useId();
  const [text, setText] = useState(() => addressOf(id));
  const [problem, setProblem] = useState<AddressProblem | null>(null);
  const save = async () => {
    const p = await setAddress(id, text);
    setProblem(p);
    if (p) return;
    setText(addressOf(id));
    if (!connect) void refreshModels(id);
    onSaved?.();
  };
  return (
    <div class="space-y-2">
      <form
        data-tip-around
        class="space-y-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div class="flex items-center gap-1">
          <label for={field} class="text-sm font-medium">
            {t('address.label')}
          </label>
          <HelpTip label={t('address.label')} text={t('address.help', { origin: location.origin })} />
        </div>
        <div class="flex gap-2">
          <TextField
            id={field}
            class="min-w-0 flex-1 font-mono"
            inputMode="url"
            autocapitalize="off"
            spellcheck={false}
            value={text}
            aria-invalid={!!problem || undefined}
            aria-describedby={problem ? `${field}-problem` : undefined}
            onInput={(e) => (setText((e.target as HTMLInputElement).value), setProblem(null))}
          />
          <Button type="submit" variant="outline" disabled={!text.trim() || (!connect && text.trim() === addressOf(id))}>
            {connect ? t('address.connect') : t('address.save')}
          </Button>
        </div>
        {problem && (
          <p id={`${field}-problem`} role="alert" class="text-xs text-danger">
            {PROBLEMS[problem]()}
          </p>
        )}
      </form>
      {!connect && <ServerState id={id} />}
    </div>
  );
}

/** What the server at the address answered: its models, or the failure with what to do and a way to ask again */
function ServerState({ id }: { id: string }) {
  const st = modelsStates.value[id];
  if (st?.loading)
    return (
      <p class="flex items-center gap-1.5 text-xs text-muted">
        <Spinner class="size-3" />
        {t('address.checking')}
      </p>
    );
  if (st?.error)
    return (
      <div>
        <ErrorNotice error={st.error} providerId={id} />
        <Button variant="outline" class="mt-1.5 text-xs" onClick={() => void refreshModels(id)}>
          {t('address.retry')}
        </Button>
      </div>
    );
  if (!st?.fetchedAt) return null;
  return <p class="text-xs text-muted">{t('address.found', { count: formatNumber(models.value.filter((m) => m.providerId === id).length) })}</p>;
}
