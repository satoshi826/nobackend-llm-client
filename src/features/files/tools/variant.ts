// Which file tools models are offered: today's (list_files, search_files, move_file and delete_file), or the shell
// (bash) in their place, with read_file, write_file, edit_file and append_file either way. The build chooses it
// (VITE_EXPERIMENTAL_SHELL=bash); the AX runs and their views (scripts/ax) set it per run. What the tools say names
// only the tools of the one offered.
import { TranslatedError } from '../../../lib/i18n';
import { skillPath } from '../../../lib/model-path';
import { t } from '../messages';

export type FileToolsVariant = 'tools' | 'bash';

let variant: FileToolsVariant = import.meta.env.VITE_EXPERIMENTAL_SHELL === 'bash' ? 'bash' : 'tools';

/** Whether models get the shell in place of the tools that list, search, move and delete files */
export const inShell = (): boolean => variant === 'bash';
export const setFileToolsVariant = (v: FileToolsVariant) => {
  variant = v;
};

// Refusals that name a next step in the tools offered
export const noFile = (path: string) => new TranslatedError(() => (inShell() ? t('shell.noFile', { path }) : t('tool.noFile', { path })));
export const notText = (name: string, mime: string) => new TranslatedError(() => (inShell() ? t('shell.notText', { name, mime }) : t('tool.notText', { name, mime })));
export const noScript = (path: string) => new TranslatedError(() => (inShell() ? t('shell.scriptNoFile', { path }) : t('script.noFile', { path })));
export const noSkillFile = (skill: string, inner: string) =>
  new TranslatedError(() => (inShell() ? t('shell.noSkillFile', { path: skillPath(skill, inner), dir: skillPath(skill, '').slice(0, -1) }) : t('tool.noSkillFile', { path: skillPath(skill, inner), pattern: skillPath(skill, '**') })));

/** How a result names listing a folder's files ('/skills/x/'): list_files with a glob, or ls -R in the shell */
export const listStep = (dir: string): string => (inShell() ? `\`ls -R ${dir.replace(/\/$/, '')}\` (bash)` : `list_files with the pattern "${dir}**"`);
/** How a result names moving a file into the working folder */
export const moveStep = (): string => (inShell() ? '`mv` (bash)' : 'move_file');
