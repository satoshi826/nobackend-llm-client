// Approval card for save_skill: shows the full draft for editing, and the changes when updating an existing skill, with
// every file it copies in (a text one readable) or removes. There is no "Always allow".
import { useEffect, useState } from 'preact/hooks';
import type { Part } from '../../../lib/providers/types';
import { resolveApproval } from '../../../state/approvals';
import { Diff } from '../../../components/Diff';
import { Button, Icon, Segmented, TextArea, TextField, Checkbox } from '../../../components/ui';
import { allSkills, plannedSkillFiles } from '../state';
import type { SkillFileCopy, SkillFilesChange } from '../tools';
import { isTextMime } from '../../../lib/paths';
import { FileRow } from '../../../components/FileRow';
import { t } from '../messages';

type ToolPart = Extract<Part, { type: 'tool' }>;

interface Draft {
  name: string;
  description: string;
  body: string;
  model_invocable: boolean;
}

/** The files of the skill as the save will change them: read again whenever the name (so the skill) changes */
function useFilesChange(name: string, copies: SkillFileCopy[], remove: string[]): SkillFilesChange | string | null {
  const [change, setChange] = useState<SkillFilesChange | string | null>(null);
  const key = JSON.stringify([name, copies, remove]);
  useEffect(() => {
    if (!copies.length && !remove.length) return;
    let alive = true;
    // Until the new one arrives the last one stays, so the card does not jump while the name is typed
    void plannedSkillFiles(name, copies, remove).then(
      (c) => alive && setChange(c),
      (e: Error) => alive && setChange(e.message)
    );
    return () => {
      alive = false;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- by their text
  }, [key]);
  return change;
}

function FilesReview({ change, update }: { change: SkillFilesChange | string; update: boolean }) {
  if (typeof change === 'string')
    return (
      <p role="alert" class="mt-3 text-xs text-danger">
        {change}
      </p>
    );
  const count = (s: string) => change.copied.filter((f) => f.status === s).length;
  return (
    <section class="mt-3 space-y-1.5">
      <h3 class="text-xs font-medium text-muted">{t('approval.files')}</h3>
      {update && (
        <p class="text-xs">{t('approval.filesSummary', { added: String(count('added')), changed: String(count('changed')), same: String(count('same') + change.kept.length), removed: String(change.removed.length) })}</p>
      )}
      <ul class="divide-y divide-line rounded-xl border border-line bg-glass">
        {change.copied.map((f) => (
          <FileRow key={f.path} path={f.path} bytes={f.bytes} status={update ? f.status : undefined} text={isTextMime(f.mime) ? () => f.data.text() : undefined} />
        ))}
        {change.removed.map((f) => (
          <FileRow key={`removed:${f.id}`} path={f.path} bytes={f.bytes} status="removed" />
        ))}
      </ul>
    </section>
  );
}

export function SkillApproval({ p }: { p: ToolPart }) {
  const init = (p.input ?? {}) as Partial<Draft> & { files?: SkillFileCopy[]; remove?: string[] };
  const copies = init.files ?? [];
  const remove = init.remove ?? [];
  const [d, setD] = useState<Draft>({ name: init.name ?? '', description: init.description ?? '', body: init.body ?? '', model_invocable: init.model_invocable !== false });
  const [reason, setReason] = useState('');
  const existing = allSkills.value.find((s) => s.name === d.name.trim());
  const [view, setView] = useState<'diff' | 'edit'>(existing ? 'diff' : 'edit');
  const set = (patch: Partial<Draft>) => setD({ ...d, ...patch });
  const descChanged = existing && existing.description !== d.description.trim();
  const change = useFilesChange(d.name.trim(), copies, remove);
  // Shown once the files are read, so what is below does not move as they arrive
  if ((copies.length || remove.length) && !change) return null;

  return (
    <div role="group" aria-label={t('approval.group')} class="my-2 rounded-lg border border-accent bg-accent-soft p-3 text-sm">
      <div class="mb-1 flex items-center gap-1.5 font-medium">
        <Icon name="book" class="size-4" />
        {existing ? t('approval.updateQuestion', { name: existing.name }) : t('approval.saveQuestion')}
      </div>
      <p class="mb-2 text-xs text-muted">
        {t('approval.help')}
      </p>
      {existing && (
        <Segmented
          label={t('approval.viewLabel')}
          items={[
            { id: 'diff', label: t('approval.tabDiff') },
            { id: 'edit', label: t('approval.tabEdit') }
          ]}
          value={view}
          onChange={setView}
          size="sm"
          class="mb-2"
        />
      )}
      {view === 'diff' && existing ? (
        <div class="space-y-2">
          {descChanged && (
            <div class="text-xs">
              <div class="text-muted">{t('description')}</div>
              <div class="text-danger line-through">{existing.description}</div>
              <div class="text-ok">{d.description}</div>
            </div>
          )}
          {existing.modelInvocable !== d.model_invocable && (
            <p class="text-xs">{t('approval.invocableChange', { before: t(existing.modelInvocable ? 'on' : 'off'), after: t(d.model_invocable ? 'on' : 'off') })}</p>
          )}
          <Diff before={existing.body} after={d.body} />
        </div>
      ) : (
        <div class="space-y-2">
          <label class="block text-xs">
            {t('name')}
            <TextField compact class="mt-0.5 block w-full font-mono" value={d.name} onInput={(e) => set({ name: (e.target as HTMLInputElement).value })} />
          </label>
          <label class="block text-xs">
            {t('description')}
            <TextArea compact class="mt-0.5 block w-full" rows={2} value={d.description} onInput={(e) => set({ description: (e.target as HTMLTextAreaElement).value })} />
          </label>
          <label class="block text-xs">
            {t('body')}
            <TextArea compact class="mt-0.5 block w-full font-mono leading-5" rows={10} value={d.body} onInput={(e) => set({ body: (e.target as HTMLTextAreaElement).value })} />
          </label>
          <Checkbox class="text-xs" checked={d.model_invocable} onChange={(v) => set({ model_invocable: v })}>
            {t('invocable')}
          </Checkbox>
        </div>
      )}
      {change && <FilesReview change={change} update={!!existing} />}
      <div class="mt-2 flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={() => resolveApproval(p.toolCallId, { approved: true, input: { ...d, files: copies, remove } })}>
          <Icon name="check" />
          {existing ? t('approval.update') : t('save')}
        </Button>
        <Button variant="outline" onClick={() => resolveApproval(p.toolCallId, { approved: false, reason: reason || undefined })}>
          <Icon name="x" />
          {t('approval.deny')}
        </Button>
        <TextField compact
          class="min-w-0 flex-1"
          placeholder={t('approval.reason')}
          value={reason}
          onInput={(e) => setReason((e.target as HTMLInputElement).value)}
        />
      </div>
    </div>
  );
}
