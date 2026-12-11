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
/**
 * How a model may do it. allow: as the tool's setting says; askDelete: the user is asked until they let models delete
 * files without asking (the delete_files setting); ask: the user is asked every time, never "always allow"
 */
export type Verdict = 'allow' | 'askDelete' | 'ask';
/** A verdict, else why it is refused */
export type Cell = Verdict | Refusal;

export const RELATIONS = ['work', 'agentsMd', 'own', 'attached', 'skill', 'skillMd', 'builtin'] as const satisfies readonly Relation[];
export const FILE_OPS = ['read', 'write', 'rename', 'moveIn', 'delete', 'page'] as const satisfies readonly FileOp[];

/**
 * The table, and how ls marks a file of a relation that differs from its place (English: the model reads it):
 * whose it is, and what it allows. A move from the working folder into it is a rename, so work's and agentsMd's
 * moveIn are never asked. A deleted file stays in the trash for a while, so the user may let deletes go without asking.
 * A skill and an AGENTS.md change only as the user sees and approves it, whatever the settings say: a skill reaches
 * every conversation that uses it, an AGENTS.md is sent as instructions with every later reply in its folder, and a
 * model following a page's planted instructions must not plant lasting ones
 */
const ACCESS: Readonly<Record<Relation, { ops: Record<FileOp, Cell>; whose?: string; note?: string }>> = {
  work: { ops: { read: 'allow', write: 'allow', rename: 'allow', moveIn: 'allow', delete: 'askDelete', page: 'allow' } },
  agentsMd: { ops: { read: 'allow', write: 'ask', rename: 'ask', moveIn: 'ask', delete: 'ask', page: 'allow' }, note: 'instructions for chats in its folder: changing it asks the user' },
  own: {
    ops: { read: 'allow', write: 'ownStays', rename: 'ownStays', moveIn: 'allow', delete: 'askDelete', page: 'ownStays' },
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

/** A cell of the table: a verdict, or the refusal's key */
export const cellOf = (rel: Relation, op: FileOp): Cell => ACCESS[rel].ops[op];

const VERDICTS: readonly Cell[] = ['allow', 'askDelete', 'ask'] satisfies Verdict[];
const isVerdict = (c: Cell): c is Verdict => VERDICTS.includes(c);

/** Whether the table lets a model do `op` to a file of this relation at all (with or without asking) */
export const allows = (rel: Relation, op: FileOp): boolean => isVerdict(cellOf(rel, op));

/** The verdict of what does both: the one that asks more */
export const stricter = (a: Verdict, b: Verdict): Verdict => (VERDICTS.indexOf(a) > VERDICTS.indexOf(b) ? a : b);

/** Why a model may not do what a cell refuses (or askNoCard: a cell that asks, to a tool that cannot), naming `path` and the next step */
export const refusal = (r: Refusal | 'askNoCard', path: string): TranslatedError => new TranslatedError(() => t(`access.${r}`, { path }));

/**
 * The cell's verdict, else throws the refusal naming `path`. canAsk: false for a tool whose approval card cannot show
 * the change (it saves what it fetches or makes), which a cell that asks refuses
 */
export function checkAccess(rel: Relation, op: FileOp, path: string, o: { canAsk?: boolean } = {}): Verdict {
  const cell = cellOf(rel, op);
  if (!isVerdict(cell)) throw refusal(cell, path);
  if (cell !== 'allow' && o.canAsk === false) throw refusal('askNoCard', path);
  return cell;
}

/**
 * The operation a move of the file at `path` is, to a path of relation `to` (same: in the file's own place, the
 * working folder or its skill): a rename, a move into the working folder, else refused (copy instead)
 */
export function moveOp(to: Relation, same: boolean, path: string): FileOp {
  if (same) return 'rename';
  if (to === 'work' || to === 'agentsMd') return 'moveIn';
  throw refusal('crossMove', path);
}

/** Whose a file of this relation is, where its place holds files of more than one ('from this chat') */
export const whoseNote = (rel: Relation): string | undefined => ACCESS[rel].whose;

/** How ls marks a file of this relation, where it differs from its place: whose it is, and what it allows */
export const accessNote = (rel: Relation): string | undefined => [ACCESS[rel].whose, ACCESS[rel].note].filter(Boolean).join(': ') || undefined;
