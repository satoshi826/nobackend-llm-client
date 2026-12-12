// The shell's commands: those models used when given a shell, and those the same tasks reach for.
import type { Command } from '../types';
import { AWK_COMMANDS } from './awk';
import { DATE_COMMANDS } from './date';
import { EDIT_COMMANDS } from './edit';
import { FILE_COMMANDS } from './files';
import { JQ_COMMANDS } from './jq';
import { SEARCH_COMMANDS } from './search';
import { TEXT_COMMANDS } from './text';

export const COMMANDS: Command[] = [...FILE_COMMANDS, ...TEXT_COMMANDS, ...SEARCH_COMMANDS, ...EDIT_COMMANDS, ...AWK_COMMANDS, ...JQ_COMMANDS, ...DATE_COMMANDS];
