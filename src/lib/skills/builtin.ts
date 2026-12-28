// Built-in skills shipped with the app (read-only; can be turned off in settings). Their bodies and
// files come with builtin-bodies.ts, which loadBuiltinBodies loads: until then a body is empty and there are no files.
import { loadTwice } from '../load-twice';
import { t } from './messages';

/** A file beside a built-in skill's SKILL.md: a text, at its path inside the skill's folder */
export interface BuiltinFile {
  path: string;
  text: string;
}

export interface BuiltinSkill {
  name: string;
  description: string;
  body: string;
  files: readonly BuiltinFile[];
  /** Offered only while this setting is on */
  needs?: 'pageApi';
}

let contents: typeof import('./builtin-bodies').BUILTIN_CONTENTS | undefined;

/** Load the built-in skills' bodies and files (once) */
export async function loadBuiltinBodies(): Promise<void> {
  contents ??= (await loadTwice(() => import('./builtin-bodies'))).BUILTIN_CONTENTS;
}

/** A built-in skill: its description and body follow the current language when read */
function builtin(name: string, description: () => string, needs?: 'pageApi'): BuiltinSkill {
  return {
    name,
    get description() {
      return description();
    },
    get body() {
      return contents?.[name]?.body() ?? '';
    },
    get files() {
      return contents?.[name]?.files ?? [];
    },
    ...(needs ? { needs } : {})
  };
}

export const BUILTIN_SKILLS: BuiltinSkill[] = [
  builtin('skill-creator', () => t('creator.description')),
  builtin('page-api', () => t('pageApi.description'), 'pageApi'),
  builtin('3d', () => t('3d.description'))
];

export const BUILTIN_NAMES = new Set(BUILTIN_SKILLS.map((s) => s.name));
