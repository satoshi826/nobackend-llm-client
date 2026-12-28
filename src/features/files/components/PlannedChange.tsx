// On a file tool's approval card, what the call will change (the tool's plan): a text file's lines added and removed
// (a SKILL.md's fields above its instructions'), a file deleted (and what else that takes away), or a file moved or
// copied; and bash's changes and the scripts its bash, python3 and node run (with Python to install first), with its command line
import type { ComponentChildren } from 'preact';
import { Diff, FieldChange } from '../../../components/Diff';
import { FileRow } from '../../../components/FileRow';
import { Disclosure } from '../../../components/ui';
import { sentences } from '../../../components/messages';
import { textBytes } from '../../../lib/db/schema';
import { formatBytes, formatNumber } from '../../../lib/i18n';
import type { SkillDraft } from '../../../lib/skills/skill';
import type { FileUses, PlannedChange } from '../tools';
import type { BashPlan } from '../tools/bash';
import type { CodeScript } from '../../../lib/sandbox/shell';
import { PYTHON_SIZE } from '../../../lib/sandbox/python';
import { PYODIDE_VERSION } from '../../../../sandbox/shell-protocol';
import { Code } from '../../../components/Markdown';
import { t } from '../messages';
import { isRecord } from '../../../lib/parse';
import { importsIn, scriptName } from '../logic';

const Files = ({ children }: { children: ComponentChildren }) => <ul class="divide-y divide-line rounded-xl border border-line bg-glass">{children}</ul>;

/** A SKILL.md's fields: all of a new skill's, else the ones that change */
function SkillFields({ before, after }: { before: SkillDraft | null; after: SkillDraft }) {
  const onOff = (v: boolean) => (v ? t('plan.on') : t('plan.off'));
  const other = (d: SkillDraft | null) => d?.frontmatter ?? '';
  return (
    <>
      {!before && <FieldChange label={t('plan.skillName')} after={after.name} />}
      {before?.description !== after.description && <FieldChange label={t('plan.description')} before={before?.description} after={after.description} />}
      {(!before || before.modelInvocable !== after.modelInvocable) && <FieldChange label={t('plan.invocable')} before={before ? onOff(before.modelInvocable) : undefined} after={onOff(after.modelInvocable)} />}
      {other(before) !== other(after) && <FieldChange label={t('plan.frontmatter')} before={before ? other(before) : undefined} after={other(after)} />}
    </>
  );
}

/** What else deleting a file takes away, in sentences ('' when nothing) */
const usesNote = (u: FileUses | undefined) =>
  sentences(u?.here && t('plan.shownHere'), !!u?.others && (u.others === 1 ? t('plan.usedElsewhereOne') : t('plan.usedElsewhere', { n: formatNumber(u.others) })));

export function FileChange({ c }: { c: PlannedChange }) {
  if (c.kind === 'delete') {
    const note = usesNote(c.uses);
    return (
      <div class="space-y-2">
        <Files>
          <FileRow path={c.path} bytes={c.bytes} status="removed" text={c.text} />
        </Files>
        {note && <p class="text-xs text-muted">{note}</p>}
      </div>
    );
  }
  if (c.kind !== 'text')
    return (
      <div class="space-y-2">
        <Files>
          <FileRow path={c.from} bytes={c.bytes} text={c.text} />
        </Files>
        {c.kind === 'move' ? <FieldChange label={t('plan.path')} before={c.from} after={c.to} /> : <FieldChange label={c.replaces ? t('plan.copyReplaces') : t('plan.copyTo')} after={c.to} />}
      </div>
    );
  const s = c.skill;
  // A content that is not text has no lines to compare
  const unchanged = c.before === c.after && c.bytes === undefined;
  return (
    <div class="space-y-2">
      <Files>
        <FileRow path={c.path} bytes={c.bytes ?? textBytes(c.after)} status={c.before === null ? 'added' : unchanged ? 'same' : 'changed'} />
      </Files>
      {s && <SkillFields before={s.before} after={s.after} />}
      {(c.before !== c.after || unchanged) && <Diff before={s ? (s.before?.body ?? '') : (c.before ?? '')} after={s ? s.after.body : c.after} />}
    </div>
  );
}

/** Files the code loads named without a press, at most */
const IMPORTS_SHOWN = 3;

/** The files the scripts bring in by importing them, and whether there may be more */
function Imports({ scripts }: { scripts: CodeScript[] }) {
  const { files, more } = importsIn(scripts);
  const label = t('shell.imports', { n: formatNumber(files.length) });
  const list = (
    <div class="mt-1">
      <Files>
        {files.map(({ path, text }) =>
          text === undefined ? (
            <li key={path} class="px-3 py-2 text-xs break-all">
              {t('shell.noText', { path })}
            </li>
          ) : (
            <FileRow key={path} path={path} bytes={textBytes(text)} text={async () => text} />
          )
        )}
      </Files>
    </div>
  );
  return (
    <>
      {files.length > IMPORTS_SHOWN ? (
        <Disclosure summary={label}>{list}</Disclosure>
      ) : (
        files.length > 0 && (
          <div>
            <div class="text-muted">{label}</div>
            {list}
          </div>
        )
      )}
      {more && <p class="text-muted">{t('shell.importsMore')}</p>}
    </>
  );
}

const isNode = (s: CodeScript) => s.argv[0] === 'node';

/**
 * On bash's approval card: every change its command line makes, each as the file tools show one, and the scripts its
 * bash, python3 and node run, each in full, after what is installed first; then the line itself. They come first: they are
 * what is approved (docs/principles.md §2), and a long line must not push them down
 */
function ShellChanges({ plan: { command, changes, scripts, installsPython } }: { plan: BashPlan }) {
  return (
    <div class="space-y-3">
      {installsPython && <p class="text-xs text-ink">{t('shell.installPython', { version: PYODIDE_VERSION, size: formatBytes(PYTHON_SIZE) })}</p>}
      {changes.map((c, i) => (
        <FileChange key={i} c={c} />
      ))}
      {scripts.length > 0 && (
        <div class="space-y-2 text-xs">
          <div class="text-muted">{t('shell.scripts')}</div>
          {scripts.map((s, i) => (
            <div key={i}>
              <div class={s.path && s.text !== undefined ? 'font-mono break-all text-muted' : 'break-all text-muted'}>{scriptName(s)}</div>
              {/* A long script scrolls within its own height, reached by the keyboard too */}
              {!!s.text && (
                <div class="mt-1 max-h-80 overflow-auto rounded-lg bg-sunken" tabIndex={0} role="region" aria-label={scriptName(s)}>
                  <Code class="m-0 p-2 font-mono leading-5 whitespace-pre-wrap text-ink" text={s.text} lang={s.kind === 'shell' ? 'sh' : isNode(s) ? 'js' : 'py'} />
                </div>
              )}
            </div>
          ))}
          <Imports scripts={scripts} />
        </div>
      )}
      <div class="text-xs">
        <div class="text-muted">{t('shell.command')}</div>
        {/* Wrapped in full, a long word broken where it must be; a long line scrolls within its own height */}
        <pre tabIndex={0} class="mt-1 max-h-60 overflow-auto rounded-lg bg-sunken p-2 font-mono leading-5 break-words whitespace-pre-wrap text-ink">{command}</pre>
      </div>
    </div>
  );
}

type FilesPlan = PlannedChange | BashPlan;
/** Every kind of plan, so that one added to the types and not here is a type error */
const PLAN_KINDS: Record<FilesPlan['kind'], true> = { text: true, delete: true, move: true, copy: true, bash: true };
/** A plan one of this feature's tools made: the core hands it on as it got it, so its kind alone tells which */
const isFilesPlan = (plan: unknown): plan is FilesPlan => isRecord(plan) && typeof plan.kind === 'string' && Object.hasOwn(PLAN_KINDS, plan.kind);

/** The approval card's view of a file tool's or bash's plan */
export function PlannedFiles({ plan }: { plan: unknown }) {
  if (!isFilesPlan(plan)) return null;
  switch (plan.kind) {
    case 'bash':
      return <ShellChanges plan={plan} />;
    case 'text':
    case 'delete':
    case 'move':
    case 'copy':
      return <FileChange c={plan} />;
  }
}
