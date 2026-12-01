// File tools: the model works on files much as a coding agent works in a directory (list, search, read with line
// numbers, write, edit, append, move or copy, delete), and saves files from the web. It names them by the paths
// lib/model-path.ts maps to a store: its conversation's working folder at /user/<folder>/ (a relative path starts
// there), each skill's folder at /skills/<name>/, and the conversation's other files at /attachments/ (read-only). A
// call that changes files says first what it will change (its plan, shown on its approval card). Everything stays in
// the browser. Pure definitions: storage and access rules come in through FileToolDeps.
import type { Tool } from '../../../lib/tools/types';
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
import type { FileToolDeps } from './types';

export * from './names';
export type * from './types';
export { globSource } from './glob';
export { MAX_MATCHES } from './search';
export { MAX_PDF_PAGES } from './read';
export { layoutText, logText } from './preview';
export { filesNote, NO_FOLDER_NOTE } from './notes';

/**
 * The file tools. Without a working folder or a loaded skill only list_files (of the top), write_file (whose first
 * file makes the folder, at the path the model gives), fetch_file, and read_file and move_file when the conversation
 * has files outside it (move_file can copy one in, making the folder): the others have nothing to work on until
 * then; preview_page only with the folder.
 * skillLoaded: a skill is loaded in the conversation, so its folder is something to work on. sees: the conversation's
 * model sees images (preview_page offers a screenshot). pageApi: the build gives shown pages the experimental page
 * API (web: with a relay)
 */
export function makeFileTools(deps: FileToolDeps, { skillLoaded, sees, pageApi }: { skillLoaded: boolean; sees: boolean; pageApi?: { web: boolean } }): Tool[] {
  const c = toolContext(deps, skillLoaded);
  const list = listTool(c);
  const read = readTool(c, sees);
  const write = writeTool(c, pageApi);
  const move = moveTool(c);
  const fetchFile = fetchTool(c);
  if (c.hasFolder) return [list, searchTool(c), read, write, editTool(c), appendTool(c), move, deleteTool(c), previewTool(c, sees), fetchFile];
  const tools = skillLoaded
    ? [list, searchTool(c), read, write, editTool(c), appendTool(c), move, deleteTool(c), fetchFile]
    : [list, ...(c.hasOutside ? [read] : []), write, ...(c.hasOutside ? [move] : []), fetchFile];
  // A call that makes the working folder says so, with the tools that come with it: the system prompt says there is none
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
