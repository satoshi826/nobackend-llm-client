// The skills feature's logic: load_skill, the skills' folders the file tools reach, and those a message was sent with.
// Importing this module registers it
import { registerMessageTransform } from '../../lib/chat/request';
import { registerDraftPart } from '../../state/drafts';
import { skillsOf } from './state';
import { skillsTransform } from './transform';

registerDraftPart(skillsOf);
registerMessageTransform(skillsTransform);
