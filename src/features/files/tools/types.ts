// What the file tools work with: the storage and access rules they get (FileToolDeps), and what they give back for
// the approval card (PlannedChange) and the tool card (FileToolDetails)
import type { FileEntry } from '../../../lib/db/catalog';
import type { Answer, AskedQuestion } from '../../../state/questions';
import type { Origin } from '../../../lib/db/schema';
import type { SkillFile } from '../../../lib/skills/files';
import type { SkillDraft } from '../../../lib/skills/skill';
import type { InspectView, PageInspection, SiteAnswer } from '../../../lib/sandbox/client';
import type { Lost } from '../../../lib/sandbox/blend-view.on-use';
import type { ModelViews } from '../../../lib/sandbox/view-3d.on-use';
import type { Over, ViewsAsked } from '../../../lib/sandbox/view-3d-options';
import type { StandInReply } from '../../../lib/chat/completions';
import type { MovedName } from '../../../lib/model-path';
import type { SyntaxProblem } from '../syntax';
import type { CodeLanguage, CodeScript, Cuts, ShellJob } from '../../../lib/sandbox/shell';
import type { Permission } from '../../../lib/tools/types';
import type { Verdict } from '../../../lib/file-access';
import { finiteOf, isOneOf, isRecord, isStrings, stringOf } from '../../../lib/parse';

/** A file in the working folder (path: inside the folder) */
export interface FolderEntry {
  path: string;
  mime: string;
  bytes: number;
}

/** A file of the conversation outside its working folder, by its name in /attachments/; own: the conversation's own (lib/file-access.ts) */
export interface OutsideFile {
  file: FileEntry;
  name: string;
  own: boolean;
}

/** The conversation's files outside its working folder, and the names of those in it now */
export interface OutsideFiles {
  files: OutsideFile[];
  moved: MovedName[];
}

/**
 * What else deleting a file of the Files tab takes away: its place in an answer of this conversation (here), and the
 * other conversations that attach it or show it in an answer (others: how many)
 */
export interface FileUses {
  here: boolean;
  others: number;
}

/** The skills' folders, by the skill's name (paths inside the folder; its SKILL.md is the skill itself) */
export interface SkillFolders {
  /**
   * Every usable skill, and when it last changed; modelInvocable: models may use it without the user picking it (else a
   * conversation reaches it only once the user picked it there)
   */
  list(): readonly { name: string; builtin: boolean; modelInvocable: boolean; updatedAt: number }[];
  /** A skill's files, its SKILL.md first */
  files(name: string): SkillFile[];
  /** A text file's text, else its bytes (undefined: no such file) */
  read(name: string, path: string): Promise<string | Blob | undefined>;
  /** A file's new data (SKILL.md: a whole SKILL.md text, which saves the skill, made when new); throws past the limits */
  write(name: string, path: string, data: string | Blob): Promise<void>;
  remove(name: string, path: string): Promise<void>;
  move(name: string, from: string, to: string): Promise<void>;
}

export interface FileToolDeps {
  /** The working folder as it is now ('todo-app/'; '' before its first file) */
  workDir(): string;
  /** The conversation's files outside the working folder, as they are now */
  attachments(): OutsideFiles;
  /** The working folder's file at a path inside it (as given, then with the extension a text file gets) */
  at(path: string): Promise<FileEntry | undefined>;
  /**
   * Write a text, or bytes of the Blob's type, at `path` in the working folder (made when there is none: named `makes`)
   * and return the file; replaced: the folder had a file there, and this is its new content; unchanged: it had this
   * text already, and nothing was saved. origin: where the content came from, when not made here (a copy of an upload
   * or a fetched file), which the file then keeps. A file there of another kind or type becomes this one, as on a disk.
   * Throws when a folder has the path
   */
  write(path: string, data: string | Blob, makes?: string, origin?: Origin): Promise<{ file: FileEntry; replaced: boolean; unchanged?: boolean }>;
  /** A text file's current text or the one before its last change (previous; '' when there is none), or a PDF's text */
  text(f: FileEntry, previous?: boolean): Promise<string>;
  /** Save a new text of a working-folder file */
  update(id: string, text: string): Promise<FileEntry>;
  /** The files in the working folder */
  list(): Promise<FolderEntry[]>;
  /**
   * Open a page of the working folder out of sight and read back what happened on it: its localStorage starts as
   * `storage`, else as its site keeps it, and what it stores is not kept. With
   * the page API on, it gets a stand-in nbl whose create answers with `replies` (standInApi), nblCalls tells what it
   * did, and nblUnused which replies no call took
   */
  inspect(
    f: FileEntry,
    o: { waitMs: number; script?: string; layout?: boolean; screenshot?: boolean; view: InspectView; selector?: string; images?: boolean; storage?: Record<string, string>; replies?: StandInReply[] },
    signal: AbortSignal
  ): Promise<PageInspection & { nblCalls?: string[]; nblUnused?: string }>;
  /**
   * A 3D model as its views see it, or its lines over a picture, drawn in the sandbox, which reaches no address for it,
   * with gltf-transform inspect's report
   */
  view3d(f: FileEntry, o: ViewsAsked & { over?: Over<FileEntry> }, signal: AbortSignal): Promise<ModelViews & { lost: Lost[] }>;
  /**
   * Ask the user, on the call's card, about sites not allowed that a tried page asked for, and do as they answer (for
   * the next run, or added to the list): their answer, or null when stopped
   */
  askSites(toolCallId: string, hosts: string[], signal: AbortSignal): Promise<SiteAnswer | null>;
  /** Ask the user questions on the call's card (ask_user): the answers, one per question, or null when stopped */
  askUser(toolCallId: string, questions: AskedQuestion[], signal: AbortSignal): Promise<Answer[] | null>;
  /** Make a picture of the view of a file's current version when it has none (a 3D model's), for its cards */
  picture(fileId: string): Promise<void>;
  /**
   * Fetch an address through the fetch page (the user is asked there) and save it in the working folder: at `to`
   * (its path there, numbered when taken, the extension its type gives when it has none; makes: the folder this
   * makes), else by the name the address gives. Throws why nothing was fetched (declined, failed or stopped) or
   * saved
   */
  fetch(url: string, signal: AbortSignal, to?: { path: string; makes?: string }): Promise<FileEntry>;
  /** A file's path as the model sees it (/user/…), when it lies in the working folder */
  pathOf(f: FileEntry): string | undefined;
  /** The first syntax error in a file's text, for the kinds checked (syntax.ts); undefined when none */
  syntax(path: string, text: string): Promise<SyntaxProblem | undefined>;
  skills: SkillFolders;
  /**
   * Run a command line in the shell, on what the conversation's model reaches (the bash tool): missing, what "command
   * not found" says of these names instead; code, what its python3 and node do
   */
  shell(line: string, o: ShellOptions): Promise<ShellCall>;
  /** Whether models may run code (RUN_CODE: python3 and node): without asking, asking, or not */
  codePermission(): Permission;
  /** The languages models may run code in (none while they may not): their commands are the shell's, the others not */
  codeLanguages(): CodeLanguage[];
  /** Whether the Python python3 runs is installed in this browser, and installing it (the user agreed) */
  python: { installed(): Promise<boolean>; install(): Promise<void> };
  /** Whether the user let models delete files without asking (DELETE_FILES) */
  deletesFreely(): boolean;
  /** Whether the user lets models use the web (Settings → Web): fetch_file is offered, and curl is in the shell */
  webUse(): boolean;
  /** Whether pages get nbl (Settings → Running code): a tried page gets a stand-in, answering with the model's nbl_replies */
  pageApi(): boolean;
}

/**
 * What a call that changes files will do, for its approval card (the tools' plan): a text file's text before (null
 * for a new file) and after, with a SKILL.md's fields; a file deleted (with what else that takes away, for a file of the
 * Files tab); or a file moved or copied (replacing one there)
 */
export type PlannedChange =
  /** bytes: the new content is not text; after only says its size, which this is */
  | { kind: 'text'; path: string; before: string | null; after: string; bytes?: number; skill?: { before: SkillDraft | null; after: SkillDraft } }
  | { kind: 'delete'; path: string; bytes: number; text?: () => Promise<string>; uses?: FileUses }
  | { kind: 'move' | 'copy'; from: string; to: string; bytes: number; text?: () => Promise<string>; replaces: boolean };

/**
 * How the shell runs a line: what "command not found" says of these names instead, what python3 and node do, and
 * which of them there are, whether curl is, and whether the one its output is for sees images
 */
export interface ShellOptions {
  missing: Record<string, string>;
  code: ShellJob['code'];
  /** The code its plan showed, where the user is asked about code: no other runs (ShellJob.shown) */
  shown?: string[];
  languages: CodeLanguage[];
  curl: boolean;
  sees: boolean;
  signal?: AbortSignal;
  /** The call it runs for, whose card shows how long it runs and what it printed last */
  toolCallId?: string;
  /** The time limit the model asked for it (none: lib/sandbox/shell.ts limitOf) */
  limitMs?: number;
}

/** A command line the shell ran: what it printed, and what it changed as lib/file-access.ts's table takes it */
export interface ShellCall {
  /** Its exit status */
  code: number;
  stdout: string;
  stderr: string;
  /** Where its output, longer than the shell keeps, was cut (`at`: the characters kept before the gap) */
  cut: Cuts;
  /** The files it read that came from outside the conversation (uploaded or fetched), by their paths: its output is data */
  outside: string[];
  /**
   * Why it ended before its end (its time ran out, or the user stopped it: its changes until then are kept), or why
   * the shell failed (nothing changed)
   */
  stopped?: string;
  /** The time limit that ended it, in ms */
  overMs?: number;
  /** Why none of its changes can be made (the table refuses one): nothing changed */
  refused?: string;
  /** What its python3 and node commands, and bash's script files, were given to run */
  scripts: CodeScript[];
  /** A command of it reaches the web (curl): a line planned runs again for real; what a run printed comes from there */
  reachesWeb?: true;
  /** Sites not allowed that its code asked for (on Ask) */
  blocked?: string[];
  /** Whether a change asks the user first, and how (lib/file-access.ts): they see every change on the approval card */
  verdict: Verdict;
  /** Its changes, as the approval card shows them */
  plans: PlannedChange[];
  /** It starts tasks once its changes are made (render … &) */
  startsTasks?: true;
  /**
   * Make its changes, then start and stop the tasks it says, for the tool call `callId`; what was made and started, in
   * words (empty: none), and the files made or changed, else throws why none was. partway: why only some could be made
   * (a folder on disk that refused one), in the language of the UI and in English; `said` then names those, and no task
   * started
   */
  apply(callId?: string): Promise<{ said: string; files: FileChange[]; partway?: Error }>;
}

/** What the tool card shows: the file of the Files tab it opens (none for a skill's), and its name */
export interface FileToolDetails {
  fileId?: string;
  name: string;
  /** The versions it changed the file from (none: it made the file) and to, when it changed one of the Files tab */
  change?: { before?: number; after: number };
  /** Sites not allowed that a tried page asked for, and what the user answered */
  sites?: SitesAsked;
}

/** A file of the Files tab a call made or changed: from the version before (none: it made the file) to the one after */
export interface FileChange {
  fileId: string;
  name: string;
  before?: number;
  after: number;
}

/** Sites not allowed that the sandbox asked for, and the user's answer (null: none, the call was stopped) */
export interface SitesAsked {
  hosts: string[];
  answer: SiteAnswer | null;
}

const SITE_ANSWERS: readonly SiteAnswer[] = ['once', 'always', 'all', 'deny'];

/** A card's sites asked, as the message stored it (an answer it does not know reads as none) */
export const parseSitesAsked = (raw: unknown): SitesAsked | undefined =>
  isRecord(raw) && isStrings(raw.hosts) ? { hosts: raw.hosts, answer: isOneOf(SITE_ANSWERS, raw.answer) ? raw.answer : null } : undefined;

/** A file tool's card details, as the message stored them */
export function parseFileToolDetails(raw: unknown): FileToolDetails | undefined {
  if (!isRecord(raw) || typeof raw.name !== 'string') return undefined;
  return { fileId: stringOf(raw.fileId), name: raw.name, change: parseChange(raw.change), sites: parseSitesAsked(raw.sites) };
}

function parseChange(raw: unknown): FileToolDetails['change'] {
  const after = isRecord(raw) ? finiteOf(raw.after) : undefined;
  if (!isRecord(raw) || after === undefined) return undefined;
  const before = finiteOf(raw.before);
  return before === undefined ? { after } : { before, after };
}

/** A file change, as the message stored it */
function parseFileChange(raw: unknown): FileChange | undefined {
  if (!isRecord(raw) || typeof raw.fileId !== 'string' || typeof raw.name !== 'string') return undefined;
  const change = parseChange(raw);
  return change && { fileId: raw.fileId, name: raw.name, ...change };
}

/** What a bash card shows once its line ran: its exit status, what it printed, the sites its code asked for, the files it made or changed */
export interface ShellDetails {
  code?: number;
  stdout?: string;
  stderr?: string;
  sites?: SitesAsked;
  files?: FileChange[];
  /** Files its code imports that were not as the card showed them, for which that code did not run */
  changed?: string[];
}

/** A bash card's details, as the message stored them */
export function parseShellDetails(raw: unknown): ShellDetails | undefined {
  if (!isRecord(raw)) return undefined;
  const files = Array.isArray(raw.files) ? raw.files.flatMap((f) => parseFileChange(f) ?? []) : undefined;
  return { code: finiteOf(raw.code), stdout: stringOf(raw.stdout), stderr: stringOf(raw.stderr), sites: parseSitesAsked(raw.sites), ...(files?.length ? { files } : {}), ...(isStrings(raw.changed) ? { changed: raw.changed } : {}) };
}
