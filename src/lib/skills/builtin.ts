// Built-in skills shipped with the app (read-only; can be turned off in settings).
import { t } from './messages';

export interface BuiltinSkill {
  name: string;
  description: string;
  body: string;
}

export const BUILTIN_SKILLS: BuiltinSkill[] = [
  {
    name: 'skill-creator',
    // Getters: the text follows the current language when read
    get description() {
      return t('creator.description');
    },
    get body() {
      return t('creator.body');
    }
  }
];

export const BUILTIN_NAMES = new Set(BUILTIN_SKILLS.map((s) => s.name));
