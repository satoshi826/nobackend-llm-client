// Files feature: documents the model writes, files the user attaches, skills' scripts run in the working folder, and
// the Files tab.
// Importing this module registers everything with the core through extension points;
// the core never imports anything from here.
import { registerComposerAddon, registerMainView, registerSettingsTab, registerSidebarTab, registerToolView, registerUserMessageExtra } from '../../components/extensions';
import { lazyComponent } from '../../components/lazy';
import { AttachButton, AttachmentChips } from './components/Composer';
import { FilesPanel } from './components/FilesPanel';
import { FileToolDetail, UserAttachments } from './components/Message';
import { pendingAttachments, selectFilesTab, takeAttachments, uploadFiles } from './state';
import { FILE_TOOL_NAMES, fileToolLabel } from './tools';
import { RUN_SKILL_SCRIPT, type ScriptDetails } from './script';
import { ScriptRun } from './components/ScriptRun';
import { t } from './messages';
import { registerMessageMedia, registerMessageTransform } from '../../lib/chat/request';
import { attachmentsMedia, attachmentsTransform } from './transform';
import './media';

export { conversationFile, openFile, openFiler, provideSkillFolders } from './state';
export type { SkillFolders } from './tools';
export { RUN_SKILL_SCRIPT } from './script';
/** Text of a PDF (or other attachable file), for reading pages fetched from the web */
export { extractText } from './extract';

registerSidebarTab({ id: 'files', label: () => t('files'), icon: 'files', Panel: FilesPanel, onSelect: selectFilesTab });
// The file manager and the file screen load their code when first opened
registerMainView({ kind: 'files', Component: lazyComponent(() => import('./filer/Filer').then((m) => m.Filer)) });
registerMainView({ kind: 'file', Component: lazyComponent(() => import('./components/FilePage').then((m) => m.FilePage)) });
registerComposerAddon({
  id: 'files',
  placement: 'inside',
  Button: AttachButton,
  Above: AttachmentChips,
  hasContent: () => pendingAttachments.value.some((a) => !a.reading),
  collect: async () => ({ attachments: await takeAttachments() }),
  onFiles: (files, conv) => void uploadFiles(files, conv)
});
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
  Detail: FileToolDetail
});
registerToolView({
  names: [RUN_SKILL_SCRIPT],
  label: () => t('script.label'),
  icon: 'code',
  summary: (p) => {
    const i = (p.input ?? {}) as { path?: string; args?: string[] };
    return i.path ? [i.path, ...(i.args ?? [])].join(' ') : undefined;
  },
  approvalNote: (p) => t('script.approvalNote', { path: (p.input as { path?: string } | undefined)?.path ?? '' }),
  doneStatus: (p) => {
    const code = (p.uiDetails as ScriptDetails | undefined)?.code;
    return code ? t('script.exit', { code }) : undefined;
  },
  Detail: ScriptRun
});
registerUserMessageExtra(UserAttachments);
registerSettingsTab({ id: 'files', label: () => t('files'), icon: 'files', Component: lazyComponent(() => import('./components/Settings').then((m) => m.FilesSettings)) });
registerMessageTransform(attachmentsTransform);
registerMessageMedia(attachmentsMedia);
