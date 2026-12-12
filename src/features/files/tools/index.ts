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
 * The file tools, all of them from the start, whatever the conversation has to work on yet (a call on what it has not
 * is refused, saying why), so their definitions stay the same as the working folder is made, a skill loaded or a
 * setting changed (a prompt cache keeps serving them); fetch_file while models may use the web. sees: the
 * conversation's model sees images (preview_page offers a screenshot). refetch: a GET a site refuses is fetched again
 * through the app (a build with a relay). scale: the share of their full caps the model's results get
 * (lib/tools/caps.ts)
 */
export function makeFileTools(deps: FileToolDeps, { sees, refetch = false, scale }: { sees: boolean; refetch?: boolean; scale?: number }): Tool[] {
  const c = toolContext(deps, scale);
  const tools: Tool[] = [
    bashTool(c, refetch),
    readTool(c, sees),
    writeTool(c, refetch),
    editTool(c),
    previewTool(c, sees),
    ...(deps.webUse() ? [fetchTool(c)] : [])
  ];
  if (deps.workDir()) return tools;
  // A call that makes the working folder says so: the note sent with the user's message says there is none
  return tools.map((tool) => ({
    ...tool,
    async execute(i, ctx) {
      const had = deps.workDir();
      const r = await tool.execute(i, ctx);
      const made = !had && deps.workDir();
      return made ? { ...r, content: `${r.content}\n${madeFolderNote(made)}` } : r;
    }
  }));
}
