// File tools: the model works on files much as a coding agent works in a directory (list, search, read with line
// numbers, write, edit, append, move or copy, delete), and saves files from the web. It names them by the paths
// lib/model-path.ts maps to a store: its conversation's working folder at /user/<folder>/ (a relative path starts
// there), each skill's folder at /skills/<name>/, and the conversation's other files at /attachments/; what it may do
// to each is lib/file-access.ts's table. A call that changes files says first what it will change (its plan, shown on
// its approval card). Everything stays in the browser. Pure definitions: storage comes in through FileToolDeps.
import type { Tool } from '../../../lib/tools/types';
import type { SandboxReach } from '../../../lib/sandbox/client';
import { toolContext } from './context';
import { listTool } from './list';
import { searchTool } from './search';
import { readTool } from './read';
import { writeTool } from './write';
import { editTool } from './edit';
import { appendTool } from './append';
import { moveTool } from './move';
import { deleteTool } from './delete';
import { previewTool } from './preview';
import { fetchTool } from './fetch';
import { madeFolderNote } from './notes';
import { bashTool } from './bash';
import { inShell } from './variant';
import type { FileToolDeps } from './types';

export * from './names';
export type * from './types';
export { globSource } from './glob';
export { MAX_MATCHES } from './search';
export { MAX_PDF_PAGES } from './read';
export { layoutText, logText } from './preview';
export { filesNote, NO_FOLDER_NOTE } from './notes';
export { outsideNames } from './context';
export { inShell, listStep, moveStep, setFileToolsVariant, type FileToolsVariant } from './variant';

/**
 * The file tools, each offered when some file the conversation has to work on (in its working folder, a loaded
 * skill's, outside the folder) lets a model do what the tool does (lib/file-access.ts): list_files (or bash, which
 * takes the place of list_files, search_files, move_file, delete_file and append_file when the shell is offered),
 * write_file (whose first file makes the folder, at the path the model gives) and fetch_file always; read_file,
 * search_files and move_file (which can copy a file in, making the folder) once there is something to read; edit_file
 * and append_file something to write; delete_file something to delete; preview_page a page to open (only the working folder's).
 * skillLoaded: a skill is loaded in the conversation, so its folder is something to work on. sees: the conversation's
 * model sees images (preview_page offers a screenshot). pageApi: pages the user shows get nbl (Settings → Running
 * code). reach: what pages in the sandbox reach (Settings → Running code); refetch: a GET a site refuses is fetched again
 * through the app (a build with a relay). scale: the share of their full caps the model's results get (lib/tools/caps.ts)
 */
export function makeFileTools(
  deps: FileToolDeps,
  { skillLoaded, sees, pageApi = false, reach, refetch = false, scale }: { skillLoaded: boolean; sees: boolean; pageApi?: boolean; reach: SandboxReach; refetch?: boolean; scale?: number }
): Tool[] {
  const c = toolContext(deps, skillLoaded, scale);
  const reads = c.offers('read');
  const writes = c.offers('write');
  // With the shell, bash lists, searches, moves and deletes (variant.ts)
  const shell = inShell() && deps.shell;
  const tools: Tool[] = [
    ...(shell ? [bashTool(c)] : [listTool(c)]),
    ...(reads ? [...(shell ? [] : [searchTool(c)]), readTool(c, sees)] : []),
    writeTool(c, reach, refetch, pageApi),
    // The shell appends with >>
    ...(writes ? [editTool(c), ...(shell ? [] : [appendTool(c)])] : []),
    ...(reads && !shell ? [moveTool(c)] : []),
    ...(c.offers('delete') && !shell ? [deleteTool(c)] : []),
    ...(c.offers('page') ? [previewTool(c, sees)] : []),
    fetchTool(c, reach)
  ];
  if (c.hasFolder) return tools;
  // A call that makes the working folder says so, with the tools that come with it: the note sent with the user's
  // message says there is none
  return tools.map((tool) => ({
    ...tool,
    async execute(i, ctx) {
      const had = deps.workDir();
      const before = deps.toolNames();
      const r = await tool.execute(i, ctx);
      const made = !had && deps.workDir();
      return made ? { ...r, content: `${r.content}\n${madeFolderNote(made, deps.toolNames().filter((n) => !before.includes(n)))}` } : r;
    }
  }));
}
