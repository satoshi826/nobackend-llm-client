// The files feature's logic: the file tools, what a message takes with it (its attachments and the objects pointed at)
// and how a model is told of them, and the task that makes a video of a scene. Importing this module registers it
import { registerMessageMedia, registerMessageTransform } from '../../lib/chat/request';
import { registerRepeatable } from '../../lib/chat/prune';
import { registerDraftPart } from '../../state/drafts';
import { snapshotAttachments } from './state/imports';
import { pointedOf } from './state/pointed';
import './state/trash';
import './state/workdir';
import './media';
import './render-task';
import { PREVIEW_3D, PREVIEW_PAGE, READ_FILE } from './tools/names';
import { attachmentsMedia, attachmentsTransform } from './transform';

export { attachedPathOf, modelPathOf } from './state/attachments';
export { approvalNote, importsIn, scriptName } from './approval-note';
/** The questions of the feature's tools that wait for the user */
export { siteQuestions } from './state/sites';
export { claimWorkDir, conversationFile, conversationPath, giveWorkDir, provideSkillFolders } from './state/workdir';
export { parseShellDetails, type PlannedChange, type SkillFolders } from './tools';
export type { BashPlan } from './tools/bash';
export { DELETE_FILES, RUN_CODE } from './tools/names';
/** Text of a PDF (or other attachable file), for reading pages fetched from the web */
export { extractText } from './extract';

registerDraftPart(snapshotAttachments);
registerDraftPart(pointedOf);
registerMessageTransform(attachmentsTransform);
registerMessageMedia(attachmentsMedia);
// What these give, the same call gets again: their old results may be left out of what is sent (not those of the tools
// that change files, nor fetch_file's, which tells where it saved a file and would save another copy if called again)
registerRepeatable(READ_FILE, PREVIEW_PAGE, PREVIEW_3D);
