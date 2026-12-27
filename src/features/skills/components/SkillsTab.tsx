// Settings > Skills: list, create, edit (with the skill's files), import (zip, folder, SKILL.md) after a review, export
import type { RefObject, TargetedEvent } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import { memo } from 'preact/compat';
import { showToast } from '../../../state/toast';
import { textBytes, type Skill } from '../../../lib/db/schema';
import { DESCRIPTION_MAX, type SkillDraft } from '../../../lib/skills/skill';
import { NAME_MAX } from '../../../lib/skills/files';
import { askConfirm } from '../../../components/ConfirmDialog';
import { Button, Chevron, Collapse, EmptyState, HelpTip, Icon, IconButton, MoreMark, ScrollArea, TextArea, TextField, Checkbox, cx, useBatches, useInPlace } from '../../../components/ui';
import { skillSettings, builtinFilesOf, builtinSkills, removeSkill, saveImported, saveSkill, setBuiltinEnabled, setModelInvocable, skills } from '../state';
import { downloadSkill } from '../screen';
import { listSkillFiles } from '../../../lib/db/skills';
import { readSkillSources, type ImportSource, type SkillPackage } from '../../../lib/skills/package';
import { droppedSources, pickedSources } from '../sources';
import { SkillFiles, type DraftFile } from './SkillFiles';
import { ImportReview } from './ImportReview';
import { FileRow } from '../../../components/FileRow';
import { t } from '../messages';
import { messageOf } from '../../../lib/parse';

const EMPTY: SkillDraft = { name: '', description: '', body: '', modelInvocable: true };
/** The user's skills drawn at first, and added each time the list scrolls near its end */
const BATCH = 40;

/** Opened in place of the button that opened it (useInPlace's area: it takes the focus and comes into view) */
function SkillEditor({ skill, area, onDone }: { skill?: Skill; area: RefObject<HTMLDivElement | null>; onDone(): void }) {
  const [d, setD] = useState<SkillDraft>(skill ? { name: skill.name, description: skill.description, body: skill.body, modelInvocable: skill.modelInvocable } : EMPTY);
  // Its files, once read (a new skill has none)
  const [files, setFiles] = useState<DraftFile[] | null>(skill ? null : []);
  const [error, setError] = useState('');
  const id = skill?.id;
  useEffect(() => {
    if (id) void listSkillFiles(id).then(setFiles);
  }, [id]);
  const set = (patch: Partial<SkillDraft>) => setD({ ...d, ...patch });
  const save = async () => {
    try {
      await saveSkill(d, skill?.id, undefined, files?.map((f) => (f.data ? { path: f.path, mime: f.mime, data: f.data } : { id: f.id, path: f.path })));
      showToast(skill ? t('tab.saved', { name: d.name }) : t('tab.created', { name: d.name }));
      onDone();
    } catch (e) {
      setError(messageOf(e));
    }
  };
  return (
    <div ref={area} tabIndex={-1} class="scroll-mt-2 space-y-3 rounded-lg border border-line p-3 outline-none" role="group" aria-label={skill ? t('tab.editGroup') : t('tab.newSkill')}>
      <label class="block text-sm">
        {t('name')}
        <TextField
          class="mt-1 block w-full font-mono"
          value={d.name}
          maxLength={NAME_MAX}
          placeholder="code-review"
          onInput={(e) => set({ name: e.currentTarget.value.toLowerCase().replace(/[\s_]+/g, '-') })}
        />
        <span class="mt-0.5 block text-xs text-muted">{t('tab.nameHelp')}</span>
      </label>
      <label class="block text-sm">
        {t('description')}
        <TextArea
          class="mt-1 block w-full"
          rows={2}
          maxLength={DESCRIPTION_MAX}
          value={d.description}
          placeholder={t('tab.descPlaceholder')}
          onInput={(e) => set({ description: e.currentTarget.value })}
        />
        <span class="mt-0.5 block text-xs text-muted">{t('tab.descHelp')}</span>
      </label>
      <label class="block text-sm">
        {t('tab.bodyMarkdown')}
        <TextArea compact
          class="mt-1 block w-full font-mono leading-5"
          rows={12}
          value={d.body}
          placeholder={t('tab.bodyPlaceholder')}
          onInput={(e) => set({ body: e.currentTarget.value })}
        />
      </label>
      <Checkbox class="text-sm" checked={d.modelInvocable} onChange={(v) => set({ modelInvocable: v })}>
        <span>
          {t('invocable')}
          <span class="block text-xs text-muted">{t('tab.invocableHelp')}</span>
        </span>
      </Checkbox>
      {files && <SkillFiles files={files} onChange={setFiles} />}
      {error && (
        <p role="alert" class="text-xs text-danger">
          {error}
        </p>
      )}
      <div class="flex justify-end gap-2">
        <Button variant="outline" onClick={onDone}>
          {t('cancel')}
        </Button>
        <Button variant="primary" onClick={() => void save()}>
          <Icon name="check" />
          {t('save')}
        </Button>
      </div>
    </div>
  );
}

/** Built-in skills (read-only; can only be turned on/off) */
function BuiltinRow({ s }: { s: Skill }) {
  const on = !skillSettings.value.value.disabledBuiltinSkills.includes(s.name);
  const files = builtinFilesOf(s.id) ?? [];
  const [open, setOpen] = useState(false);
  return (
    <li class="rounded-lg border border-line p-3">
      <div class="flex items-start gap-2">
        <Icon name="book" class="mt-0.5 size-4 shrink-0 text-faint" />
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-mono text-sm font-medium">{s.name}</span>
            <span class="rounded bg-glass-strong px-1.5 py-0.5 text-[11px] text-muted">{t('tab.builtin')}</span>
          </div>
          <p class="mt-0.5 text-xs text-muted">{s.description}</p>
          <div class="mt-2 flex flex-wrap items-center gap-3 text-xs">
            <Checkbox checked={on} onChange={(v) => void setBuiltinEnabled(s.name, v)}>
              {t('tab.use')}
            </Checkbox>
            <button type="button" class="flex min-h-6 items-center gap-1 text-muted hover:text-ink" aria-expanded={open} onClick={() => setOpen(!open)}>
              {t('tab.body')}
              <Chevron open={open} />
            </button>
          </div>
          <Collapse open={open} class="pt-2">
            <pre tabIndex={0} class="max-h-64 overflow-auto rounded-lg bg-sunken p-2 text-xs leading-5 whitespace-pre-wrap">{s.body}</pre>
            {files.length > 0 && (
              <section class="mt-2 space-y-1" aria-label={t('files.title')}>
                <h5 class="text-xs font-semibold text-muted">{t('files.title')}</h5>
                <ul class="divide-y divide-line rounded-xl border border-line bg-glass">
                  {files.map((f) => (
                    <FileRow key={f.path} path={f.path} bytes={textBytes(f.text)} text={async () => f.text} />
                  ))}
                </ul>
              </section>
            )}
          </Collapse>
        </div>
      </div>
    </li>
  );
}

/** One of the user's skills; drawn again only when it changes (not when more of the list is drawn) */
const SkillRow = memo(function SkillRow({ s }: { s: Skill }) {
  // Edited in place of the row; the keyboard comes back to its Edit button
  const edit = useInPlace<HTMLButtonElement>();
  if (edit.open) {
    return (
      <li>
        <SkillEditor skill={s} area={edit.area} onDone={() => edit.close(true)} />
      </li>
    );
  }
  return (
    <li class="rounded-lg border border-line p-3">
      <div class="flex items-start gap-2">
        <Icon name="book" class="mt-0.5 size-4 shrink-0 text-faint" />
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-mono text-sm font-medium">{s.name}</span>
            {s.createdBy === 'model' && (
              <span class="rounded bg-accent-soft px-1.5 py-0.5 text-[11px] text-accent-text" data-tip={t('tab.byModelTitle')}>
                {t('tab.byModel')}
              </span>
            )}
          </div>
          <p class="mt-0.5 line-clamp-2 text-xs text-muted">{s.description}</p>
          <Checkbox class="mt-2 text-xs" checked={s.modelInvocable} onChange={(v) => void setModelInvocable(s.id, v)}>
            {t('invocable')}
          </Checkbox>
        </div>
        <div class="flex shrink-0 items-center">
          <IconButton ref={edit.control} label={t('tab.editAria', { name: s.name })} title={t('edit')} onClick={edit.show}>
            <Icon name="edit" class="size-4" />
          </IconButton>
          <IconButton label={t('tab.exportAria', { name: s.name })} title={t('tab.export')} onClick={() => void downloadSkill(s)}>
            <Icon name="download" class="size-4" />
          </IconButton>
          <IconButton
            label={t('tab.deleteAria', { name: s.name })}
            title={t('delete')}
            variant="remove"
            onClick={() =>
              void askConfirm({ title: t('tab.deleteTitle'), message: t('tab.deleteMessage', { name: s.name }), confirmLabel: t('delete'), danger: true }).then((ok) => {
                if (ok) void removeSkill(s.id);
              })
            }
          >
            <Icon name="trash" class="size-4" />
          </IconButton>
        </div>
      </div>
    </li>
  );
});

export function SkillsTab() {
  const list = skills.value;
  // A new skill is written in a form opened under the list's heading; the keyboard comes back to its button
  const add = useInPlace<HTMLButtonElement>();
  const file = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  // Skills read from what was picked or dropped, each saved or skipped after its review
  const [queue, setQueue] = useState<SkillPackage[]>([]);
  const batches = useBatches(list.length, BATCH, useContext(ScrollArea), []);

  const onImport = async (sources: ImportSource[]) => {
    if (!sources.length) return;
    const r = await readSkillSources(sources);
    if (r.errors.length) showToast(t('tab.importFailed', { list: r.errors.join(' / ') }), 'error');
    setQueue((q) => [...q, ...r.packages]);
  };
  const picked = (e: TargetedEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    if (input.files?.length) void onImport(pickedSources(input.files));
    input.value = '';
  };
  const next = () => setQueue((q) => q.slice(1));
  const pkg = queue[0];

  return (
    <div
      class={cx('-m-2 space-y-4 rounded-2xl p-2 transition', over && 'bg-glass-strong')}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (e.dataTransfer) void droppedSources(e.dataTransfer).then(onImport);
      }}
    >
      <p data-tip-around class="text-xs leading-5 text-muted">
        {t('tab.intro')}
        <HelpTip label={t('tab.about')} text={t('tab.details')} class="ml-1" />
      </p>
      <p class="rounded-lg bg-warn-soft p-2.5 text-xs text-warn">
        {t('tab.warning')}
      </p>
      <div class="flex flex-wrap gap-2">
        <Button ref={add.control} variant="outline" onClick={add.show} disabled={add.open}>
          <Icon name="plus" class="size-4" />
          {t('tab.newSkill')}
        </Button>
        <Button variant="outline" onClick={() => file.current?.click()}>
          <Icon name="upload" class="size-4" />
          {t('tab.import')}
        </Button>
        <Button variant="outline" onClick={() => folder.current?.click()}>
          <Icon name="folder" class="size-4" />
          {t('tab.importFolder')}
        </Button>
        <input ref={file} type="file" accept=".md,.markdown,.zip,text/markdown,text/plain,application/zip" multiple class="hidden" onChange={picked} />
        {/* A folder picker (the attribute is not in Preact's types) */}
        <input ref={folder} type="file" {...{ webkitdirectory: true }} class="hidden" onChange={picked} />
      </div>
      <p class="-mt-2 text-xs text-muted">{t('tab.importHint')}</p>
      <section class="space-y-2">
        <h4 class="text-xs font-semibold text-muted">{t('tab.builtin')}</h4>
        <ul class="space-y-2">
          {builtinSkills.value.map((s) => (
            <BuiltinRow key={s.id} s={s} />
          ))}
        </ul>
      </section>
      <h4 class="text-xs font-semibold text-muted">{t('tab.yours')}</h4>
      {add.open && <SkillEditor area={add.area} onDone={() => add.close(true)} />}
      {list.length === 0 && !add.open ? (
        <EmptyState icon="book">{t('none')}</EmptyState>
      ) : (
        <ul class="space-y-2">
          {list.slice(0, batches.limit).map((s) => (
            <SkillRow key={s.id} s={s} />
          ))}
        </ul>
      )}
      <MoreMark batches={batches} />
      {pkg && (
        <ImportReview
          key={queue.length}
          pkg={pkg}
          left={queue.length - 1}
          onSkip={next}
          onSave={async () => {
            const existed = skills.value.some((s) => s.name === pkg.draft.name);
            await saveImported(pkg);
            showToast(existed ? t('tab.importedUpdated', { name: pkg.draft.name }) : t('tab.imported', { name: pkg.draft.name }));
            next();
          }}
        />
      )}
    </div>
  );
}
