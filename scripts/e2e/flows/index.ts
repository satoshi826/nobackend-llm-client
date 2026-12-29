// The flows npm run e2e runs (../run.ts), each in a fresh browser context on the production build with mock providers.
// They find things the way a user does: by role and visible (English) label.
import { branches, builtinSearch, chat, drafts, errors, instructions, leftRunning, newChatEntries, sentMeanwhile, sidebar, switching, temporary, thinking, usage } from './chat.ts';
import { backup, cleared, heldOpen, install, keysMovedLater, keysUnread, mirror, olderAgain, moved, storageLost } from './data.ts';
import { fetchAsk, fetchFail } from './fetch.ts';
import { fonts } from './fonts.ts';
import { binaryFiles, codeEditor, files, filesMove, folderBackup, longTexts, pickedFolder, siteFiles, trash, triedPage, vision, workingFolder } from './files.ts';
import { backCloses, phoneBack } from './back.ts';
import { drawerSwipe } from './drawer.ts';
import { shareTarget, shortcuts } from './share.ts';
import { motionPhone, motionWide } from './nav.ts';
import type { Flow } from './helpers.ts';
import { imageBookmarks, imageReferences, images, goOn, tasks, video } from './media.ts';
import { local } from './local.ts';
import { notifications } from './notify.ts';
import { startCut, update } from './offline.ts';
import { openai } from './openai.ts';
import { filePreview } from './preview.ts';
import { prices } from './prices.ts';
import { bpyBoolean, codeRun, python, pythonNetwork, pythonPackages, pythonStop } from './python.ts';
import { pageApi, sandboxEscape, sandboxNetwork, sandboxRefetch } from './sandbox.ts';
import { keyboardChatFiles, keyboardSettingsFirst, keyboardSettingsSecond, phone } from './screens.ts';
import { shell, shellCurl, shellPictures } from './shell.ts';
import { approvalPlan, skillScripts } from './skills.ts';
import { modelWeb } from './web.ts';
import { blendViewer, gpuLost, keptLibraries, model3d, modelPictures, modelRealistic, modelViewer, modelViewerChat, renderWebgl2, sceneBlend, sceneDrag, sceneEverything, sceneExport, sceneLocked, sceneSave, sceneTogether, sceneVideo } from './model.ts';
import { takenOver } from './tabs.ts';
import { aboutApp, backgroundCut, keepAnswering, stepLimit } from './tools.ts';

export type { Flow } from './helpers.ts';

export const FLOWS: Flow[] = [chat, backup, install, mirror, storageLost, moved, heldOpen, keysMovedLater, keysUnread, olderAgain, cleared, files, filesMove, triedPage, images, keyboardChatFiles, keyboardSettingsFirst, keyboardSettingsSecond, fetchAsk, fetchFail, sandboxNetwork, sandboxEscape, sandboxRefetch, pageApi, binaryFiles, vision, siteFiles, update, startCut, phone, temporary, skillScripts, approvalPlan, python, pythonPackages, pythonStop, pythonNetwork, codeRun, bpyBoolean, shell, shellCurl, shellPictures, usage, errors, video, tasks, goOn, imageReferences, imageBookmarks, sidebar, switching, leftRunning, sentMeanwhile, drafts, branches, stepLimit, backgroundCut, keepAnswering, aboutApp, thinking, builtinSearch, openai, prices, instructions, newChatEntries, workingFolder, trash, codeEditor, longTexts, filePreview, local, pickedFolder, folderBackup, notifications, backCloses, phoneBack, shareTarget, shortcuts, motionPhone, motionWide, drawerSwipe, modelWeb, fonts, model3d, modelPictures, gpuLost, renderWebgl2, modelViewer, modelViewerChat, blendViewer, modelRealistic, sceneTogether, sceneSave, sceneBlend, sceneLocked, sceneEverything, sceneDrag, sceneVideo, sceneExport, keptLibraries, takenOver];
