// What a model may do to a file, by the file's relation to the conversation it works in and the operation: one table.
// Tools, listings, the system prompt, run_javascript's read-only folders and approval cards all take their answer
// from it (through lib/model-path.ts, which finds a path's relation); a tool still refuses what a file cannot be used
// for (its type), but never decides who may do what to it. A copy is a read and a write; running a file or sending it
// to a provider is a read. Pure: a refusal is a TranslatedError that says what to do instead.
import { TranslatedError } from './i18n';
import { t } from './messages';

/**
 * A file's relation to the conversation: in its working folder; an AGENTS.md in it (in any of its folders, as any
 * folder may become a chat's working folder, whose AGENTS.md every reply there is sent with); its own outside it
 * (made or uploaded in it, still at the top of the Files tab); attached from elsewhere; a user skill's file, or its
 * SKILL.md (the skill itself); a built-in skill's file
 */
export type Relation = 'work' | 'agentsMd' | 'own' | 'attached' | 'skill' | 'skillMd' | 'builtin';
/**
 * What is done to it: read it (also list, search, run or send it); write its path (new or replaced); rename it within
 * its place; move it from another place into the working folder; delete it; open it as a page
 */
export type FileOp = 'read' | 'write' | 'rename' | 'moveIn' | 'delete' | 'page';
/** Why a model may not, each with the next step (lib/messages.ts access.*) */
export type Refusal = 'ownStays' | 'attached' | 'attachedDelete' | 'skillMd' | 'builtin' | 'crossMove' | 'page';
/** allow: as the tool's setting says; ask: the user is asked every time, never "always allow"; else refused */
export type Cell = 'allow' | 'ask' | Refusal;

export const RELATIONS = ['work', 'agentsMd', 'own', 'attached', 'skill', 'skillMd', 'builtin'] as const satisfies readonly Relation[];
export const FILE_OPS = ['read', 'write', 'rename', 'moveIn', 'delete', 'page'] as const satisfies readonly FileOp[];

/**
 * The table, and how list_files and ls mark a file of a relation that differs from its place (English: the model reads it):
 * whose it is, and what it allows. A move from the working folder into it is a rename, so work's and agentsMd's
 * moveIn are never asked. An AGENTS.md changes only as the user sees and approves it, whatever the settings say: it is
 * sent as instructions with every later reply in its folder, and a model following a page's planted instructions
 * must not plant lasting ones
 */
const ACCESS: Readonly<Record<Relation, { ops: Record<FileOp, Cell>; whose?: string; note?: string }>> = {
  work: { ops: { read: 'allow', write: 'allow', rename: 'allow', moveIn: 'allow', delete: 'ask', page: 'allow' } },
  agentsMd: { ops: { read: 'allow', write: 'ask', rename: 'ask', moveIn: 'ask', delete: 'ask', page: 'allow' }, note: 'instructions for chats in its folder: changing it asks the user' },
  own: {
    ops: { read: 'allow', write: 'ownStays', rename: 'ownStays', moveIn: 'allow', delete: 'ask', page: 'ownStays' },
    whose: 'from this chat',
    note: 'move it into the working folder to change it'
  },
  attached: {
    ops: { read: 'allow', write: 'attached', rename: 'attached', moveIn: 'attached', delete: 'attachedDelete', page: 'attached' },
    whose: 'attached from elsewhere',
    note: 'read-only, copy it to change it'
  },
  skill: { ops: { read: 'allow', write: 'ask', rename: 'ask', moveIn: 'crossMove', delete: 'ask', page: 'page' } },
  skillMd: { ops: { read: 'allow', write: 'ask', rename: 'skillMd', moveIn: 'crossMove', delete: 'skillMd', page: 'page' } },
  builtin: { ops: { read: 'allow', write: 'builtin', rename: 'builtin', moveIn: 'crossMove', delete: 'builtin', page: 'page' }, note: 'read-only' }
};

/** A cell of the table: allow, ask, or the refusal's key */
export const cellOf = (rel: Relation, op: FileOp): Cell => ACCESS[rel].ops[op];

/** Whether the table lets a model do `op` to a file of this relation at all (with or without asking) */
export const allows = (rel: Relation, op: FileOp): boolean => ['allow', 'ask'].includes(cellOf(rel, op));

/** The refusals whose next step is a tool's: in a conversation with the shell, they name its commands instead */
const IN_SHELL = new Set(['ownStays', 'attached', 'crossMove', 'page', 'askNoCard'] as const);
type InShell = typeof IN_SHELL extends Set<infer K> ? K : never;
const words = (key: Refusal | 'askNoCard', path: string, shell?: boolean) =>
  new TranslatedError(() => (shell && IN_SHELL.has(key as InShell) ? t(`shell.${key as InShell}`, { path }) : t(`access.${key}`, { path })));

/** Why a model may not do what a cell refuses, naming `path` and the next step (shell: in the shell's commands) */
export const refusal = (r: Refusal, path: string, shell?: boolean): TranslatedError => words(r, path, shell);

/**
 * allow (the tool's setting decides) or ask (the user every time), else throws the refusal naming `path`. canAsk:
 * false for a tool whose approval card cannot show the change (it saves what it fetches or makes), which a cell that
 * asks refuses. shell: the conversation has the shell in place of the tools that list, move and delete files, and the
 * next step names its commands
 */
export function checkAccess(rel: Relation, op: FileOp, path: string, o: { canAsk?: boolean; shell?: boolean } = {}): 'allow' | 'ask' {
  const cell = cellOf(rel, op);
  if (cell === 'allow') return cell;
  if (cell === 'ask') {
    if (o.canAsk === false) throw words('askNoCard', path, o.shell);
    return cell;
  }
  throw refusal(cell, path, o.shell);
}

/**
 * The operation a move of the file at `path` is, to a path of relation `to` (same: in the file's own place, the
 * working folder or its skill): a rename, a move into the working folder, else refused (copy instead)
 */
export function moveOp(to: Relation, same: boolean, path: string, shell?: boolean): FileOp {
  if (same) return 'rename';
  if (to === 'work' || to === 'agentsMd') return 'moveIn';
  throw refusal('crossMove', path, shell);
}

/** Whose a file of this relation is, where its place holds files of more than one ('from this chat') */
export const whoseNote = (rel: Relation): string | undefined => ACCESS[rel].whose;

/** How list_files and ls mark a file of this relation, where it differs from its place: whose it is, and what it allows */
export const accessNote = (rel: Relation): string | undefined => [ACCESS[rel].whose, ACCESS[rel].note].filter(Boolean).join(': ') || undefined;
