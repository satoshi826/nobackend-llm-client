// The files an answer made or changed, from what its tool calls recorded (tools/context.ts changed, bash's files)
import type { Part } from '../../lib/providers/types';
import { BASH, FILE_TOOL_NAMES, parseFileToolDetails, parseShellDetails, type FileChange } from './tools';

/** The files of the Files tab a tool's call made or changed, from what it recorded */
export function callChanges(tool: string, recorded: unknown): readonly FileChange[] {
  if (tool === BASH) return parseShellDetails(recorded)?.files ?? [];
  const d = FILE_TOOL_NAMES.includes(tool) ? parseFileToolDetails(recorded) : undefined;
  return d?.fileId && d.change ? [{ fileId: d.fileId, name: d.name, ...d.change }] : [];
}

/**
 * The files of the Files tab an answer (its parts) made or changed, each once, in the order first changed: from the version before
 * its first change (none: the answer made it) to the one after its last
 */
export function answerChanges(parts: readonly Part[]): FileChange[] {
  const byFile = new Map<string, FileChange>();
  const add = (c: FileChange) => {
    const had = byFile.get(c.fileId);
    const last = { fileId: c.fileId, name: c.name, after: c.after };
    byFile.set(c.fileId, !had ? c : had.before === undefined ? last : { ...last, before: had.before });
  };
  for (const p of parts) if (p.type === 'tool') callChanges(p.name, p.uiDetails).forEach(add);
  return [...byFile.values()];
}

/**
 * The version of a file an answer shows (a link to it in its text): the one its last change made, by this answer or
 * the latest before it in the conversation (history: its messages in order, up to and with the answer); undefined when
 * none of them changed it
 */
export function shownVersion(history: readonly { parts: readonly Part[] }[], fileId: string): number | undefined {
  for (let i = history.length - 1; i >= 0; i--) {
    const c = answerChanges(history[i]?.parts ?? []).find((x) => x.fileId === fileId);
    if (c) return c.after;
  }
  return undefined;
}
