// File tools: the model works on files much as a coding agent works in a directory (the shell lists, searches,
// appends, moves, copies and deletes; read_file reads with line numbers, write_file and edit_file write), and saves
// files from the web. It names them by the paths
// lib/model-path.ts maps to a store: its conversation's working folder at /user/<folder>/ (a relative path starts
// there), each skill's folder at /skills/<name>/, and the conversation's other files at /attachments/; what it may do
// to each is lib/file-access.ts's table. A call that changes files says first what it will change (its plan, shown on
// its approval card). Everything stays in the browser. Pure definitions: storage comes in through FileToolDeps.
import type { Tool } from '../../../lib/tools/types';
import type { SandboxReach } from '../../../lib/sandbox/client';
import { toolContext } from './context';
import { readTool } from './read';
import { writeTool } from './write';
import { editTool } from './edit';
import { previewTool } from './preview';
import { fetchTool } from './fetch';
import { madeFolderNote } from './notes';
import { bashTool } from './bash';
import type { FileToolDeps } from './types';

export * from './names';
export type * from './types';
export { parseFileToolDetails, parseShellDetails, parseSitesAsked } from './types';
export { MAX_PDF_PAGES } from './read';
export { layoutText, logText } from './preview';
export { filesNote, NO_FOLDER_NOTE } from './notes';
export { pathContext } from './context';

/**
 * The file tools, each offered when some file the conversation has to work on (in its working folder, a loaded
 * skill's, outside the folder) lets a model do what the tool does (lib/file-access.ts): bash (whose cp or mv can
 * bring a file in, making the folder) and write_file (whose first file makes the folder, at the path the model gives)
 * always, and fetch_file while models may use the web; read_file once there is something to read; edit_file something
 * to write; preview_page a page to open (only the working folder's).
 * skillLoaded: a skill is loaded in the conversation, so its folder is something to work on. sees: the conversation's
 * model sees images (preview_page offers a screenshot). pageApi: pages the user shows get nbl (Settings → Running
 * code). reach: what pages in the sandbox reach (Settings → Running code); lineReach: what a model's bash line reaches
 * (none while models may not use the web: Settings → Web); refetch: a GET a site refuses is fetched again through the
 * app (a build with a relay). scale: the share of their full caps the model's results get (lib/tools/caps.ts)
 */
export function makeFileTools(
  deps: FileToolDeps,
  {
    skillLoaded,
    sees,
    pageApi = false,
    reach,
    lineReach,
    refetch = false,
    scale
  }: { skillLoaded: boolean; sees: boolean; pageApi?: boolean; reach: SandboxReach; lineReach: SandboxReach; refetch?: boolean; scale?: number }
): Tool[] {
  const c = toolContext(deps, skillLoaded, scale);
  const tools: Tool[] = [
    bashTool(c, lineReach, refetch),
    ...(c.offers('read') ? [readTool(c, sees)] : []),
    writeTool(c, reach, refetch, pageApi),
    ...(c.offers('write') ? [editTool(c)] : []),
    ...(c.offers('page') ? [previewTool(c, sees, pageApi)] : []),
    ...(deps.webUse() ? [fetchTool(c, reach)] : [])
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
