// The flows npm run e2e runs (../run.ts), each in a fresh browser context on the production build with mock providers.
// They find things the way a user does: by role and visible (English) label.
import { branches, chat, drafts, errors, instructions, models, newChatEntries, sidebar, switching, temporary, thinking, usage } from './chat.ts';
import { backup, install, keep, lock, mirror } from './data.ts';
import { fetchFail, fetchLeak, fetchPage } from './fetch.ts';
import { binaryFiles, files, folders, missingFiles, pdf, siteFiles, triedPage, vision, workingFolder } from './files.ts';
import type { Flow } from './helpers.ts';
import { imageParams, imageReferences, images, video } from './media.ts';
import { offline, update } from './offline.ts';
import { pageApi, sandboxEscape, sandboxNetwork, sandboxRefetch } from './sandbox.ts';
import { keyboardChat, keyboardFiles, keyboardSettingsFirst, keyboardSettingsSecond, phone, settings } from './screens.ts';
import { approvalPlan, skillFiles, skills, skillScripts, skillWrite } from './skills.ts';
import { aboutApp, listModels, shellCalls, stepLimit } from './tools.ts';

export type { Flow } from './helpers.ts';

export const FLOWS: Flow[] = [chat, lock, backup, keep, install, mirror, files, folders, missingFiles, triedPage, images, settings, keyboardChat, keyboardFiles, keyboardSettingsFirst, keyboardSettingsSecond, fetchPage, fetchLeak, fetchFail, sandboxNetwork, sandboxEscape, sandboxRefetch, pageApi, pdf, binaryFiles, vision, siteFiles, update, offline, phone, models, temporary, skills, skillFiles, skillScripts, skillWrite, approvalPlan, usage, errors, video, imageReferences, imageParams, sidebar, switching, drafts, branches, stepLimit, shellCalls, aboutApp, listModels, thinking, instructions, newChatEntries, workingFolder];
