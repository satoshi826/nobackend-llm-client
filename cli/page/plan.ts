// What a tool call will do, as lines for the terminal: what the app's approval card shows (PlannedChange.tsx)
import { importsIn, scriptName, type BashPlan, type PlannedChange } from '../../src/features/files/logic';
import { lineDiff } from '../../src/lib/diff';
import { formatBytes, formatNumber } from '../../src/lib/i18n';
import { isRecord } from '../../src/lib/parse';
import { PYTHON_SIZE } from '../../src/lib/sandbox/python';
import { t } from '../messages';
import type { Line } from '../protocol';

type FilesPlan = PlannedChange | BashPlan;
const PLAN_KINDS: Record<FilesPlan['kind'], true> = { text: true, delete: true, move: true, copy: true, bash: true };
const isFilesPlan = (plan: unknown): plan is FilesPlan => isRecord(plan) && typeof plan.kind === 'string' && Object.hasOwn(PLAN_KINDS, plan.kind);

/** Unchanged lines shown on each side of a change */
const CONTEXT = 3;

/** A path of the folder the CLI runs in as the user knows it, from there */
export const pathHere = (path: string, folder: string): string => (path.startsWith(`/user/${folder}/`) ? path.slice(`/user/${folder}/`.length) : path);

/** A text's change: every line added and removed, with the lines around them */
function diffLines(path: string, before: string | null, after: string): Line[] {
  // A new file's last line break makes no line
  const all = before === null ? lineDiff('', after.replace(/\n$/, '')) : lineDiff(before, after);
  const near = all.map((_, i) => all.slice(Math.max(0, i - CONTEXT), i + CONTEXT + 1).some((l) => l.type !== 'same'));
  const out: Line[] = [{ text: `${before === null ? '+' : '±'} ${path}`, as: 'strong' }];
  for (let i = 0; i < all.length; i++) {
    const l = all[i];
    if (!l) continue;
    if (near[i]) {
      out.push(l.type === 'same' ? { text: `    ${l.text}`, as: 'dim' } : { text: `  ${l.type === 'add' ? '+' : '-'} ${l.text}`, as: l.type });
      continue;
    }
    const from = i;
    while (i + 1 < all.length && !near[i + 1]) i++;
    out.push({ text: `  ${t('sameLines', { n: formatNumber(i - from + 1) })}`, as: 'dim' });
  }
  return out;
}

/** Files whose text models take as instructions (lib/file-access.ts) */
const INSTRUCTS = /^\/skills\/|(^|\/)AGENTS\.md$/i;

async function changeLines(c: PlannedChange, folder: string): Promise<Line[]> {
  const here = (path: string) => pathHere(path, folder);
  switch (c.kind) {
    case 'text':
      return diffLines(here(c.path), c.before, c.after);
    case 'delete':
      return [{ text: t('deletes', { path: here(c.path), size: formatBytes(c.bytes) }), as: 'del' }];
    case 'move':
    case 'copy':
      return [
        { text: t(c.kind === 'move' ? 'moves' : 'copies', { from: here(c.from), to: here(c.to) }), as: 'strong' },
        ...(c.text && INSTRUCTS.test(c.to) ? block((await c.text()).replace(/\n$/, '')) : [])
      ];
  }
}

const block = (text: string): Line[] => text.split('\n').map((l) => ({ text: `    ${l}` }));

async function bashLines(p: BashPlan, folder: string): Promise<Line[]> {
  const imports = importsIn(p.scripts);
  return [
    ...(p.installsPython ? [{ text: t('installsPython', { size: formatBytes(PYTHON_SIZE) }) }] : []),
    ...(await Promise.all(p.changes.map((c) => changeLines(c, folder)))).flat(),
    ...p.scripts.flatMap((s): Line[] => [
      { text: `${t('runsCode')} ${scriptName(s.path ? { ...s, path: pathHere(s.path, folder) } : s)}`, as: 'dim' },
      ...(s.text ? block(s.text.replace(/\n$/, '')) : [])
    ]),
    // A terminal opens nothing in place: each in full, as the scripts are
    ...imports.files.flatMap((f): Line[] => [{ text: `${t('imports')} ${pathHere(f.path, folder)}`, as: 'dim' }, ...(f.text ? block(f.text.replace(/\n$/, '')) : [])]),
    ...(imports.more ? [{ text: t('importsMore') }] : []),
    ...(p.unseen ? [{ text: t('unseen') }] : []),
    { text: t('command'), as: 'dim' as const },
    ...block(p.command)
  ];
}

/** The lines that say what a call will do; input: what it was given, for a tool whose plan is not of files; folder: the one the CLI runs in */
export async function planLines(plan: unknown, input: unknown, folder: string): Promise<Line[]> {
  if (!isFilesPlan(plan)) return block(JSON.stringify(input, null, 2));
  return plan.kind === 'bash' ? bashLines(plan, folder) : changeLines(plan, folder);
}

/**
 * A bash line that needs no question although bash is asked about: it changes nothing, or only what the user let go
 * unasked in this folder (deleting files, running code, which may do whatever a line can)
 */
export const runsUnasked = (plan: unknown): boolean =>
  isFilesPlan(plan) && plan.kind === 'bash' && !plan.asks && !plan.installsPython && plan.changes.every((c) => c.kind === 'delete') && (!plan.unseen || plan.scripts.some((s) => s.kind !== 'shell'));
