// What an approval says of a call of this feature's tools, beside its plan: what it reaches, whom it concerns, what not
// being asked again would let go, and the names of the scripts it runs
import { sentences } from '../../lib/i18n';
import { skillOfPath } from '../../lib/model-path';
import { fieldsOf, stringOf } from '../../lib/parse';
import { pendingApprovals } from '../../state/approvals';
import type { CodeFile, CodeScript } from '../../lib/sandbox/shell';
import { settings } from '../../state/settings';
import { t } from './messages';
import { BASH, DELETE_FILES, EDIT_FILE, PREVIEW_PAGE, RUN_CODE, WRITE_FILE } from './tools/names';

/** The file tools that change files: their approvals show the change planned */
const CHANGES = new Set([WRITE_FILE, EDIT_FILE]);

/** The note of a call that waits for the user ('' for none) */
export function approvalNote(p: { name: string; toolCallId: string; input?: unknown }): string {
  const { sandboxNetwork } = settings.value;
  // A line that runs code reaches what the sandbox's network does, and asks as RUN_CODE says (its plan says so), or only
  // to install Python; one whose only asks are deletes asks as deleting files does
  if (p.name === BASH) {
    const pending = pendingApprovals.value[p.toolCallId];
    const network = t(`shell.network.${sandboxNetwork}`);
    if (pending?.toolName === RUN_CODE) return sentences(network, t('shell.codeNote'));
    if (pending?.toolName === DELETE_FILES) return t('shell.deleteNote');
    return fieldsOf(pending?.plan).installsPython === true ? network : '';
  }
  // A page tried reaches what the sandbox's network does; a change to a skill reaches every conversation that uses it
  if (p.name === PREVIEW_PAGE) return sandboxNetwork === 'none' ? '' : t(`tool.previewNetwork.${sandboxNetwork}`);
  const skill = CHANGES.has(p.name) ? skillOfPath(stringOf(fieldsOf(p.input).path) ?? '') : undefined;
  return skill ? t('plan.skillNote', { skill }) : '';
}

/** The files scripts bring in by importing them, but the scripts themselves, and whether there may be more known only as they run */
export const importsIn = (scripts: CodeScript[]): { files: CodeFile[]; more: boolean } => ({
  files: [...new Map(scripts.flatMap((s) => (s.imports ?? []).map((f) => [f.path, f]))).values()].filter((f) => !scripts.some((s) => s.path === f.path)),
  more: scripts.some((s) => s.importsMore)
});

/**
 * What a python3, node or blender command runs, named: its file, the code given with -c or -e, the script on stdin, or
 * a module of Python's own; blender with no script, by its command
 */
export function scriptName(s: CodeScript): string {
  const [command = ''] = s.argv;
  if (s.kind === 'code') return s.text ? t('shell.codeGiven', { flag: command === 'node' ? 'node -e' : command === 'blender' ? 'blender --python-expr' : `${command} -c` }) : s.argv.join(' ');
  if (s.kind === 'stdin') return t('shell.stdin', { command });
  if (s.text !== undefined) return s.path ?? '';
  return s.path ? t('shell.noText', { path: s.path }) : t('shell.module', { name: s.argv.join(' ') });
}
