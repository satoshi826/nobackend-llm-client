// Files feature: documents the model writes, files the user attaches, the shell over them (bash, whose python3 and
// node run code, as do the Run buttons of code blocks and of .js and .py files), and the Files tab.
// Importing this module registers what shows it with the core through extension points, and its logic (logic.ts);
// the core never imports anything from here.
import './logic';
import { registerAssistantExtra, registerChatHeaderPart, registerCodeOutput, registerComposerAddon, registerFileLink, registerFilePreview, registerMainView, registerSettingsTab, registerSidebarTab, registerTaskView, registerToolView, registerUserMessageExtra, type ToolPart } from '../../components/extensions';
import { lazyComponent } from '../../components/lazy';
import { SettingsPanelPlaceholder } from '../../components/placeholders';
import { AskPlaceholder, FilePreviewPlaceholder, FilerPlaceholder } from './components/placeholders';
import { attachEntry, AttachButton, AttachmentChips } from './components/Composer';
import { withSceneVideos } from './components/SceneVideos';
import { showsWorkDir, WorkDirControl } from './components/WorkDir';
import { FilesPanel } from './components/FilesPanel';
import { AnswerChanges, ChangesButton, FileLink, FileToolDetail, UserAttachments } from './components/Message';
import { runningLines, selectFilesTab, siteQuestions, uploadFiles } from './state';
import { pendingQuestions } from '../../state/questions';
import { ASK_USER, BASH, DELETE_FILES, FILE_TOOL_NAMES, fileToolLabel, parseFileToolDetails, parseShellDetails, RUN_CODE } from './tools';
import { approvalNote } from './logic';
import { PlannedFiles } from './components/PlannedChange';
import { ShellRun } from './components/ShellRun';
import { CodeBlockOutput } from './components/RunOutput';
import { RENDER_TASK } from './render-task';
import { formatNumber } from '../../lib/i18n';
import { t } from './messages';
import { fieldsOf, listOf, stringOf } from '../../lib/parse';

/** A line's status once it ended: its exit code, when not 0 */
const exitStatus = (p: ToolPart) => {
  const code = parseShellDetails(p.uiDetails)?.code;
  return code ? t('shell.exit', { code }) : undefined;
};

export { openFiler } from './state';

registerSidebarTab({ id: 'files', label: () => t('files'), icon: 'files', Panel: FilesPanel, onSelect: selectFilesTab });
// The file manager, and what a stored file shows in the preview, load their code when first opened
registerMainView({ kind: 'files', Component: lazyComponent(() => import('./filer/Filer').then((m) => m.Filer), { placeholder: FilerPlaceholder }) });
registerFilePreview(withSceneVideos(lazyComponent(() => import('./components/FilePreview').then((m) => m.FilePreview), { placeholder: FilePreviewPlaceholder })));
registerComposerAddon({
  id: 'files',
  placement: 'inside',
  Button: AttachButton,
  Above: AttachmentChips,
  onFiles: (files, conv) => void uploadFiles(files, conv),
  entry: attachEntry
});
// The chat's working folder, seen and given in the header
registerChatHeaderPart({ id: 'workdir', shown: showsWorkDir, Component: WorkDirControl });
/** A call waiting for the user's answer about sites its code or page asked for */
const siteWaiting = (p: ToolPart) => (siteQuestions.value[p.toolCallId] ? t('ask.waiting') : undefined);
registerToolView({
  names: FILE_TOOL_NAMES,
  label: fileToolLabel,
  icon: 'file',
  summary: (p) => parseFileToolDetails(p.uiDetails)?.name ?? stringOf(fieldsOf(p.input).path) ?? '',
  doneStatus: (p) => (p.name === 'read_file' ? t('tool.readDone') : undefined),
  waitingStatus: siteWaiting,
  approvalNote,
  Plan: PlannedFiles,
  Detail: FileToolDetail
});
// bash: its card shows the command line and what it printed; its approval card every change the line makes, or the
// scripts its python3 and node run
registerToolView({
  names: [BASH],
  label: () => t('shell.label'),
  icon: 'code',
  summary: (p) => stringOf(fieldsOf(p.input).command),
  approvalNote,
  Plan: PlannedFiles,
  doneStatus: exitStatus,
  waitingStatus: siteWaiting,
  since: (p) => runningLines.value[p.toolCallId]?.since,
  Detail: ShellRun
});
// render --frames … &: a video of a scene, made as a task
registerTaskView({
  kind: RENDER_TASK,
  icon: 'video',
  label: () => t('render.label'),
  doing: () => t('render.doing'),
  summary: (x) => ('render' in x && x.render ? t('render.summary', { name: x.render.out, n: formatNumber(x.render.frames) }) : '')
});
// ask_user: its card asks the model's questions while the answer waits, then shows what was answered
registerToolView({
  names: [ASK_USER],
  label: () => t('tool.askUser'),
  icon: 'help',
  summary: (p) => listOf(fieldsOf(p.input).questions).map((q) => stringOf(fieldsOf(q).question) ?? '').join(' / '),
  doneStatus: () => t('ask.answered'),
  waitingStatus: (p) => (pendingQuestions.value[p.toolCallId] ? t('ask.waiting') : undefined),
  Detail: lazyComponent(() => import('./components/Ask').then((m) => m.AskDetail), { placeholder: AskPlaceholder })
});
// Not tools: the settings "Always allow" on a bash card sets (running code, or deletes alone), named on its button
registerToolView({ names: [RUN_CODE], label: () => t('tool.runCode') });
registerToolView({ names: [DELETE_FILES], label: () => t('tool.deleteFiles') });
registerUserMessageExtra(UserAttachments);
// Under an answer, the files it made or changed
registerAssistantExtra({ id: 'file-changes', Tray: { Button: ChangesButton, Content: AnswerChanges } });
registerFileLink(FileLink);
registerCodeOutput(CodeBlockOutput);
registerSettingsTab({ id: 'files', label: () => t('files'), icon: 'files', Component: lazyComponent(() => import('./components/Settings').then((m) => m.FilesSettings), { placeholder: SettingsPanelPlaceholder }) });
