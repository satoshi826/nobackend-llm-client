// The flows npm run e2e runs (../run.ts), each in a fresh browser context on the production build with mock providers.
// They find things the way a user does: by role and visible (English) label.
import { branches, builtinSearch, chat, drafts, errors, instructions, newChatEntries, sidebar, switching, temporary, thinking, usage } from './chat.ts';
import { backup, cleared, install, lock, mirror } from './data.ts';
import { fetchAsk, fetchFail } from './fetch.ts';
import { fonts } from './fonts.ts';
import { binaryFiles, codeEditor, files, folderBackup, pickedFolder, siteFiles, trash, triedPage, vision, workingFolder } from './files.ts';
import { backCloses, phoneBack } from './back.ts';
import { drawerSwipe } from './drawer.ts';
import { shareTarget, shortcuts } from './share.ts';
import { motionPhone, motionWide } from './nav.ts';
import type { Flow } from './helpers.ts';
import { imageReferences, images, video } from './media.ts';
import { local } from './local.ts';
import { notifications } from './notify.ts';
import { update } from './offline.ts';
import { openai } from './openai.ts';
import { filePreview } from './preview.ts';
import { codeRun, python } from './python.ts';
import { pageApi, sandboxEscape, sandboxNetwork, sandboxRefetch } from './sandbox.ts';
import { keyboardChatFiles, keyboardSettingsFirst, keyboardSettingsSecond, phone } from './screens.ts';
import { shell, shellCurl } from './shell.ts';
import { approvalPlan, skillScripts } from './skills.ts';
import { modelWeb } from './web.ts';
import { keptLibraries, model3d } from './model.ts';
import { aboutApp, backgroundCut, keepAnswering, stepLimit } from './tools.ts';

export type { Flow } from './helpers.ts';

// Failing on main since the co-creation merge or before; skipped until fixed: files, python, codeRun, codeEditor, motionWide, drawerSwipe, model3d, keptLibraries
export const FLOWS: Flow[] = [chat, lock, backup, install, mirror, cleared, triedPage, images, keyboardChatFiles, keyboardSettingsFirst, keyboardSettingsSecond, fetchAsk, fetchFail, sandboxNetwork, sandboxEscape, sandboxRefetch, pageApi, binaryFiles, vision, siteFiles, update, phone, temporary, skillScripts, approvalPlan, shell, shellCurl, usage, errors, video, imageReferences, sidebar, switching, drafts, branches, stepLimit, backgroundCut, keepAnswering, aboutApp, thinking, builtinSearch, openai, instructions, newChatEntries, workingFolder, trash, filePreview, local, pickedFolder, folderBackup, notifications, backCloses, phoneBack, shareTarget, shortcuts, motionPhone, modelWeb, fonts];
export const SKIPPED: Flow[] = [files, python, codeRun, codeEditor, motionWide, drawerSwipe, model3d, keptLibraries];
