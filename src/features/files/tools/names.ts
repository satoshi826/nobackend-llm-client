import { t } from '../messages';

export const READ_FILE = 'read_file';
export const WRITE_FILE = 'write_file';
export const EDIT_FILE = 'edit_file';
export const FETCH_FILE = 'fetch_file';
export const PREVIEW_PAGE = 'preview_page';
export const PREVIEW_3D = 'preview_3d';
export const BASH = 'bash';
export const ASK_USER = 'ask_user';
/**
 * Not tools: settings beside theirs, of what the user may let go without asking, allow or forbid. Running code (a bash
 * line that runs python3 or node); deleting a file a model may delete (bash rm, a move over a file)
 */
export const RUN_CODE = 'run_code';
export const DELETE_FILES = 'delete_files';
/** The file tools whose cards show a file (bash's shows its command line) */
const ON_FILES = [READ_FILE, WRITE_FILE, EDIT_FILE, FETCH_FILE, PREVIEW_3D];
/**
 * The tools that work on files, set together in settings and allowed until the user chooses otherwise (a delete asks
 * as DELETE_FILES says, any change under /skills or to an AGENTS.md every time; fetch_file is confirmed in the fetch page)
 */
export const FILE_TOOLS = [...ON_FILES, BASH];
export const FILE_TOOLS_DEFAULT = 'allow' as const;
/** Every name a file tool that shows a file had, so the cards of older answers still show (create_file is now write_file) */
export const FILE_TOOL_NAMES = [...ON_FILES, PREVIEW_PAGE, 'create_file'];

const LABEL_KEYS = {
  [READ_FILE]: 'tool.read',
  [WRITE_FILE]: 'tool.create',
  create_file: 'tool.create',
  [EDIT_FILE]: 'tool.edit',
  [FETCH_FILE]: 'tool.fetch',
  [PREVIEW_PAGE]: 'tool.preview',
  [PREVIEW_3D]: 'tool.preview3d'
} as const;
/** Tool card title for a file tool (undefined for other tools) */
export function fileToolLabel(name: string): string | undefined {
  const key = Object.entries(LABEL_KEYS).find(([n]) => n === name)?.[1];
  return key && t(key);
}
