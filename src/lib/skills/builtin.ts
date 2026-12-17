// Built-in skills shipped with the app (read-only; can be turned off in settings). Their bodies come with
// builtin-bodies.ts, which loadBuiltinBodies loads: until then a body is empty.
import { t } from './messages';

export interface BuiltinSkill {
  name: string;
  description: string;
  body: string;
  /** Offered only while this setting is on */
  needs?: 'pageApi';
}

let bodyOf: ((name: string) => string) | undefined;

/** Load the built-in skills' bodies (once) */
export async function loadBuiltinBodies(): Promise<void> {
  bodyOf ??= (await import('./builtin-bodies')).builtinBody;
}

/** A built-in skill: its description and body follow the current language when read */
function builtin(name: string, description: () => string, needs?: 'pageApi'): BuiltinSkill {
  return {
    name,
    get description() {
      return description();
    },
    get body() {
      return bodyOf?.(name) ?? '';
    },
    ...(needs ? { needs } : {})
  };
}

export const BUILTIN_SKILLS: BuiltinSkill[] = [
  builtin('skill-creator', () => t('creator.description')),
  builtin('page-api', () => t('pageApi.description'), 'pageApi'),
  builtin('scene-3d', () => t('scene3d.description'))
];

export const BUILTIN_NAMES = new Set(BUILTIN_SKILLS.map((s) => s.name));
