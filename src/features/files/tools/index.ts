// File tools: the model works on files much as a coding agent works in a directory (the shell lists, searches,
// appends, moves, copies and deletes; read_file reads with line numbers, write_file and edit_file write), and saves
// files from the web. It names them by the paths
// lib/model-path.ts maps to a store: its conversation's working folder at /user/<folder>/ (a relative path starts
// there), each skill's folder at /skills/<name>/, and the conversation's other files at /attachments/; what it may do
// to each is lib/file-access.ts's table. A call that changes files says first what it will change (its plan, shown on
// its approval card). Everything stays in the browser. Pure definitions: storage comes in through FileToolDeps.
import type { Tool } from '../../../lib/tools/types';
import { toolContext } from './context';
import { readTool } from './read';
import { writeTool } from './write';
import { editTool } from './edit';
import { previewTool } from './preview';
import { preview3dTool } from './preview3d';
import { askTool } from './ask';
import { fetchTool } from './fetch';
import { madeFolderNote } from './notes';
import { bashTool } from './bash';
import type { FileToolDeps } from './types';
import { EDIT_FILE, PREVIEW_3D, PREVIEW_PAGE, READ_FILE } from './names';

export * from './names';
export type * from './types';
export { parseFileToolDetails, parseShellDetails, parseSitesAsked } from './types';
export { MAX_PDF_PAGES } from './read';
export { layoutText, logText } from './preview';
export { filesNote, NO_FOLDER_NOTE } from './notes';
export { pathContext } from './context';
export { parseAskDetails, type AskDetails } from './ask';

/**
 * The file tools: bash (whose cp or mv can bring a file in, making the working folder) and write_file (whose first file
 * makes it, at the path the model gives) always, fetch_file while models may use the web; read_file, edit_file and
 * preview_page once the working folder is made, so a conversation that never works on files is not sent them, and
 * preview_3d with them, deferred (its line in load_tools until it is loaded), unless the user turned it off (preview3d:
 * Settings → Files). Their definitions do not depend on settings or on the files there are (a call on what is not
 * there or turned off is refused, saying why), and those that come with the folder go after the others: making it
 * moves the start of what is sent once, keeping the tools before them. sees: the conversation's model sees images
 * (preview_page offers a screenshot). refetch: a GET a site refuses is fetched again through the app (a build with a
 * relay). scale: the share of their full caps the model's results get (lib/tools/caps.ts)
 */
export function makeFileTools(
  deps: FileToolDeps,
  { sees, refetch = false, scale, preview3d = true }: { sees: boolean; refetch?: boolean; scale?: number; preview3d?: boolean }
): Tool[] {
  const c = toolContext(deps, scale);
  const always: Tool[] = [bashTool(c, refetch, sees), writeTool(c, refetch), ...(deps.webUse() ? [fetchTool(c, sees)] : []), askTool(c)];
  const withFolder = [readTool(c, sees), editTool(c), previewTool(c, sees), ...(preview3d ? [preview3dTool(c, sees)] : [])];
  if (deps.workDir()) return [...always, ...withFolder];
  // A call that makes the working folder says so, with the tools that come with it: the note sent with the user's
  // message says there is none
  const came = withFolder.map((t) => t.name);
  return always.map((tool) => ({
    ...tool,
    async execute(i, ctx) {
      const had = deps.workDir();
      const r = await tool.execute(i, ctx);
      const made = !had && deps.workDir();
      return made ? { ...r, content: `${r.content}\n${madeFolderNote(made, came)}` } : r;
    }
  }));
}

/**
 * The tools that come with the working folder (preview_3d unless turned off), each with what a call of one, or of
 * load_tools with it, is told while there is none
 */
export function withoutFolder(preview3d: boolean): Record<string, string> {
  const names = [READ_FILE, EDIT_FILE, PREVIEW_PAGE, ...(preview3d ? [PREVIEW_3D] : [])];
  return Object.fromEntries(names.map((n) => [n, `${n} comes with the working folder, which this conversation does not have yet: write, copy or fetch its first file into /user/<folder>/<path> to make it, and ${n} is there from your next step on.`]));
}
