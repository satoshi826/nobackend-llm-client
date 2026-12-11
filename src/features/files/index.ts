// Files feature: documents the model writes, files the user attaches, JavaScript run in the working folder
// (run_javascript, which the sandbox feature offers), and the Files tab.
// Importing this module registers everything with the core through extension points;
// the core never imports anything from here.
import { registerChatHeaderPart, registerComposerAddon, registerFilePreview, registerMainView, registerSettingsTab, registerSidebarTab, registerToolView, registerUserMessageExtra, type ToolPart } from '../../components/extensions';
import { lazyComponent } from '../../components/lazy';
import { SettingsPanelPlaceholder } from '../../components/placeholders';
import { FilePreviewPlaceholder, FilerPlaceholder } from './components/placeholders';
import { attachEntry, AttachButton, AttachmentChips } from './components/Composer';
import { showsWorkDir, WorkDirControl } from './components/WorkDir';
import { FilesPanel } from './components/FilesPanel';
import { FileToolDetail, UserAttachments } from './components/Message';
import { selectFilesTab, takeAttachments, uploadFiles } from './state';
import { draftOf } from '../../state/drafts';
import { settings } from '../../state/settings';
import { pendingApprovals } from '../../state/approvals';
import { sentences } from '../../components/messages';
import { BASH, DELETE_FILES, EDIT_FILE, FILE_TOOL_NAMES, fileToolLabel, parseFileToolDetails, PREVIEW_PAGE, READ_FILE, WRITE_FILE } from './tools';
import { PlannedFiles } from './components/PlannedChange';
import { skillOfPath } from '../../lib/model-path';
import { parseScriptDetails, RUN_JAVASCRIPT } from './script';
import { ScriptRun } from './components/ScriptRun';
import { t } from './messages';
import { registerMessageMedia, registerMessageTransform } from '../../lib/chat/request';
import { registerRepeatable } from '../../lib/chat/prune';
import { attachmentsMedia, attachmentsTransform } from './transform';
import './media';
import { fieldsOf, stringOf, stringsOf } from '../../lib/parse';

/** The file tools that change files: their approval cards show the change planned */
const CHANGES = new Set([WRITE_FILE, EDIT_FILE]);
/** A run's status once it ended: its exit code, when not 0 */
const exitStatus = (p: ToolPart) => {
  const code = parseScriptDetails(p.uiDetails)?.code;
  return code ? t('script.exit', { code }) : undefined;
};

export { claimWorkDir, conversationFile, conversationPath, javascriptTool, modelPathOf, openFiler, provideSkillFolders } from './state';
export type { SkillFolders } from './tools';
export { RUN_JAVASCRIPT } from './script';
export { SAVE_SCRIPT_FILES } from './tools/names';
/** Text of a PDF (or other attachable file), for reading pages fetched from the web */
export { extractText } from './extract';

registerSidebarTab({ id: 'files', label: () => t('files'), icon: 'files', Panel: FilesPanel, onSelect: selectFilesTab });
// The file manager, and what a stored file shows in the preview, load their code when first opened
registerMainView({ kind: 'files', Component: lazyComponent(() => import('./filer/Filer').then((m) => m.Filer), { placeholder: FilerPlaceholder }) });
registerFilePreview(lazyComponent(() => import('./components/FilePreview').then((m) => m.FilePreview), { placeholder: FilePreviewPlaceholder }));
registerComposerAddon({
  id: 'files',
  placement: 'inside',
  Button: AttachButton,
  Above: AttachmentChips,
  hasContent: (conv) => draftOf(conv.id).attachments.some((a) => !a.reading),
  collect: async (conv) => ({ attachments: await takeAttachments(conv) }),
  onFiles: (files, conv) => void uploadFiles(files, conv),
  entry: attachEntry
});
// The chat's working folder, seen and given in the header
registerChatHeaderPart({ id: 'workdir', shown: showsWorkDir, Component: WorkDirControl });
registerToolView({
  names: FILE_TOOL_NAMES,
  label: fileToolLabel,
  icon: 'file',
  summary: (p) => parseFileToolDetails(p.uiDetails)?.name ?? stringOf(fieldsOf(p.input).path) ?? '',
  doneStatus: (p) => (p.name === 'read_file' ? t('tool.readDone') : undefined),
  // A change to a skill reaches every conversation that uses it; a page tried reaches what the sandbox's network does
  approvalNote: (p) => {
    const network = settings.value.sandboxNetwork;
    if (p.name === PREVIEW_PAGE) return network === 'none' ? '' : t(`tool.previewNetwork.${network}`);
    const skill = CHANGES.has(p.name) ? skillOfPath(stringOf(fieldsOf(p.input).path) ?? '') : undefined;
    return skill ? t('plan.skillNote', { skill }) : '';
  },
  Plan: PlannedFiles,
  Detail: FileToolDetail
});
registerToolView({
  names: [RUN_JAVASCRIPT],
  label: () => t('script.label'),
  icon: 'code',
  summary: (p) => {
    const i = fieldsOf(p.input);
    const path = stringOf(i.path);
    return path ? [path, ...stringsOf(i.args)].join(' ') : undefined;
  },
  editableField: { key: 'code', label: () => t('script.codeField') },
  approvalNote: () => sentences(t(`script.network.${settings.value.sandboxNetwork}`), t('script.approvalNote')),
  Plan: PlannedFiles,
  doneStatus: exitStatus,
  Detail: ScriptRun
});
// bash: its card shows the command line and what it printed; its approval card every change the line makes, or the
// Python scripts it runs
registerToolView({
  names: [BASH],
  label: () => t('shell.label'),
  icon: 'code',
  summary: (p) => stringOf(fieldsOf(p.input).command),
  // A line that runs Python reaches what the sandbox's network does, and asks as run_javascript does (its plan says so);
  // one whose only asks are deletes asks as deleting files does
  approvalNote: (p) => {
    const as = pendingApprovals.value[p.toolCallId]?.toolName;
    return as === RUN_JAVASCRIPT ? sentences(t(`script.network.${settings.value.sandboxNetwork}`), t('shell.pythonNote')) : as === DELETE_FILES ? t('shell.deleteNote') : '';
  },
  Plan: PlannedFiles,
  doneStatus: exitStatus,
  Detail: ScriptRun
});
// Not a tool: the setting "Always allow" on a bash card that only deletes sets, named on its button
registerToolView({ names: [DELETE_FILES], label: () => t('tool.deleteFiles') });
registerUserMessageExtra(UserAttachments);
registerSettingsTab({ id: 'files', label: () => t('files'), icon: 'files', Component: lazyComponent(() => import('./components/Settings').then((m) => m.FilesSettings), { placeholder: SettingsPanelPlaceholder }) });
registerMessageTransform(attachmentsTransform);
registerMessageMedia(attachmentsMedia);
// What these give, the same call gets again: their old results may be left out of what is sent (not those of the tools
// that change files, nor fetch_file's, which tells where it saved a file and would save another copy if called again)
registerRepeatable(READ_FILE, PREVIEW_PAGE, RUN_JAVASCRIPT);
