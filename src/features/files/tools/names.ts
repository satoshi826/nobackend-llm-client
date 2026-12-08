import { t } from '../messages';

export const LIST_FILES = 'list_files';
export const SEARCH_FILES = 'search_files';
export const READ_FILE = 'read_file';
export const WRITE_FILE = 'write_file';
export const EDIT_FILE = 'edit_file';
export const APPEND_FILE = 'append_file';
export const MOVE_FILE = 'move_file';
export const DELETE_FILE = 'delete_file';
export const FETCH_FILE = 'fetch_file';
export const PREVIEW_PAGE = 'preview_page';
export const BASH = 'bash';
export const RUN_JAVASCRIPT = 'run_javascript';
/** The file tools whose cards show a file (bash's shows its command line) */
const ON_FILES = [LIST_FILES, SEARCH_FILES, READ_FILE, WRITE_FILE, EDIT_FILE, APPEND_FILE, MOVE_FILE, DELETE_FILE, FETCH_FILE];
/**
 * The tools that work on files, set together in settings and allowed until the user chooses otherwise (a delete and
 * any change under /skills ask every time anyway; fetch_file is confirmed in the fetch page)
 */
export const FILE_TOOLS = [...ON_FILES, BASH];
export const FILE_TOOLS_DEFAULT = 'allow' as const;
/** Every name a file tool that shows a file had, so the cards of older answers still show (create_file is now write_file) */
export const FILE_TOOL_NAMES = [...ON_FILES, PREVIEW_PAGE, 'create_file'];

const LABEL_KEYS = {
  [LIST_FILES]: 'tool.list',
  [SEARCH_FILES]: 'tool.search',
  [READ_FILE]: 'tool.read',
  [WRITE_FILE]: 'tool.create',
  create_file: 'tool.create',
  [EDIT_FILE]: 'tool.edit',
  [APPEND_FILE]: 'tool.append',
  [MOVE_FILE]: 'tool.move',
  [DELETE_FILE]: 'tool.delete',
  [FETCH_FILE]: 'tool.fetch',
  [PREVIEW_PAGE]: 'tool.preview'
} as const;
/** Tool card title for a file tool (undefined for other tools) */
export const fileToolLabel = (name: string): string | undefined => (name in LABEL_KEYS ? t(LABEL_KEYS[name as keyof typeof LABEL_KEYS]) : undefined);
