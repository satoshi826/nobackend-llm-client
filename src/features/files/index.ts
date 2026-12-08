// Files feature: documents the model writes, files the user attaches, JavaScript run in the working folder
// (run_javascript, which the sandbox feature offers), and the Files tab.
// Importing this module registers everything with the core through extension points;
// the core never imports anything from here.
import { registerChatHeaderPart, registerComposerAddon, registerFilePreview, registerMainView, registerSettingsTab, registerSidebarTab, registerToolView, registerUserMessageExtra } from '../../components/extensions';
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
import type { BashPlan } from './tools/bash';
import { sentences } from '../../components/messages';
import { APPEND_FILE, BASH, DELETE_FILE, EDIT_FILE, FILE_TOOL_NAMES, fileToolLabel, LIST_FILES, MOVE_FILE, PREVIEW_PAGE, READ_FILE, SEARCH_FILES, WRITE_FILE } from './tools';
import { PlannedFileChange, PlannedScriptRun, PlannedShellChanges } from './components/PlannedChange';
import { skillOfPath } from '../../lib/model-path';
import { RUN_JAVASCRIPT, type ScriptDetails } from './script';
import { ScriptRun } from './components/ScriptRun';
import { t } from './messages';
import { registerMessageMedia, registerMessageTransform } from '../../lib/chat/request';
import { registerRepeatable } from '../../lib/chat/prune';
import { attachmentsMedia, attachmentsTransform } from './transform';
import './media';

/** The file tools that change files: their approval cards show the change planned */
const CHANGES = new Set([WRITE_FILE, EDIT_FILE, APPEND_FILE, MOVE_FILE, DELETE_FILE]);

export { claimWorkDir, conversationFile, conversationPath, javascriptTool, modelPathOf, openFiler, provideSkillFolders } from './state';
export type { SkillFolders } from './tools';
export { inShell, listStep, moveStep, setFileToolsVariant } from './tools';
export { RUN_JAVASCRIPT } from './script';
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
  summary: (p) => {
    const d = p.uiDetails as { name?: string } | undefined;
    const i = (p.input ?? {}) as { path?: string; pattern?: string };
    return d?.name ?? i.path ?? i.pattern ?? '';
  },
  doneStatus: (p) => (p.name === 'read_file' ? t('tool.readDone') : undefined),
  // A change to a skill (where a copy or a move puts the file) reaches every conversation that uses it; a page tried
  // reaches what the sandbox's network does
  approvalNote: (p) => {
    const network = settings.value.sandboxNetwork;
    if (p.name === PREVIEW_PAGE) return network === 'none' ? '' : t(`tool.previewNetwork.${network}`);
    const i = (p.input ?? {}) as { path?: string; to?: string };
    const skill = CHANGES.has(p.name) ? skillOfPath(i.to ?? i.path ?? '') : undefined;
    return skill ? t('plan.skillNote', { skill }) : '';
  },
  Plan: PlannedFileChange,
  Detail: FileToolDetail
});
registerToolView({
  names: [RUN_JAVASCRIPT],
  label: () => t('script.label'),
  icon: 'code',
  summary: (p) => {
    const i = (p.input ?? {}) as { path?: string; args?: string[] };
    return i.path ? [i.path, ...(i.args ?? [])].join(' ') : undefined;
  },
  editableField: { key: 'code', label: () => t('script.codeField') },
  approvalNote: () => sentences(t(`script.network.${settings.value.sandboxNetwork}`), t('script.approvalNote')),
  Plan: PlannedScriptRun,
  doneStatus: (p) => {
    const code = (p.uiDetails as ScriptDetails | undefined)?.code;
    return code ? t('script.exit', { code }) : undefined;
  },
  Detail: ScriptRun
});
// bash: its card shows the command line and what it printed; its approval card every change the line makes, or the
// Python scripts it runs
registerToolView({
  names: [BASH],
  label: () => t('shell.label'),
  icon: 'code',
  summary: (p) => (p.input as { command?: string } | undefined)?.command,
  // A line that runs Python reaches what the sandbox's network does, and asks as run_javascript does
  approvalNote: (p) => ((pendingApprovals.value[p.toolCallId]?.plan as BashPlan | undefined)?.python.length ? sentences(t(`script.network.${settings.value.sandboxNetwork}`), t('shell.pythonNote')) : ''),
  Plan: PlannedShellChanges,
  doneStatus: (p) => {
    const code = (p.uiDetails as ScriptDetails | undefined)?.code;
    return code ? t('script.exit', { code }) : undefined;
  },
  Detail: ScriptRun
});
registerUserMessageExtra(UserAttachments);
registerSettingsTab({ id: 'files', label: () => t('files'), icon: 'files', Component: lazyComponent(() => import('./components/Settings').then((m) => m.FilesSettings), { placeholder: SettingsPanelPlaceholder }) });
registerMessageTransform(attachmentsTransform);
registerMessageMedia(attachmentsMedia);
// What these give, the same call gets again: their old results may be left out of what is sent (not those of the tools
// that change files, nor fetch_file's, which tells where it saved a file and would save another copy if called again)
registerRepeatable(READ_FILE, LIST_FILES, SEARCH_FILES, PREVIEW_PAGE, RUN_JAVASCRIPT);
