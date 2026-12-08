// Built-in skills shipped with the app (read-only; can be turned off in settings).
import { PAGE_API_EXAMPLE, t } from './messages';

export interface BuiltinSkill {
  name: string;
  description: string;
  body: string;
  /** Offered only while this setting is on */
  needs?: 'pageApi';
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
  },
  {
    name: 'page-api',
    needs: 'pageApi',
    get description() {
      return t('pageApi.description');
    },
    get body() {
      return `${t('pageApi.body')}\n\n${PAGE_API_EXAMPLE}`;
    }
  }
];

export const BUILTIN_NAMES = new Set(BUILTIN_SKILLS.map((s) => s.name));
