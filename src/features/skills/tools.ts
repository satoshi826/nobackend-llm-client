// The skill tool: load_skill loads the body of a skill listed in the note sent with the user's message, and lists the files of its folder,
// which file tools and run_javascript reach at /skills/<name>/. It runs entirely in the browser; nothing is sent out
import type { Skill } from '../../lib/db/schema';
import { skillBlock } from '../../lib/skills/skill';
import type { SkillFile } from '../../lib/skills/files';
import { skillPath } from '../../lib/model-path';
import { t as tm } from '../../lib/messages';
import { isTextMime } from '../../lib/paths';
import type { Tool } from '../../lib/tools/types';
import { t } from './messages';
import { TranslatedError } from '../../lib/i18n';
import { listStep } from '../files';

export const LOAD_SKILL = 'load_skill';

/** Files of a skill listed at once at most (load_skill's result) */
const LISTED_FILES = 50;

/** The skills there are, for a call that names one there is not */
const unknownSkill = (name: string, names: string[]) =>
  new TranslatedError(() => (names.length ? tm('modelPath.unknownSkill', { name, names: names.join(', ') }) : tm('modelPath.noSkills', { name })));

/** files: a skill's files (none for a built-in one) */
export function makeSkillTool(list: Pick<Skill, 'id' | 'name' | 'body'>[], files: (skillId: string) => Promise<SkillFile[]>): Tool<{ name: string }> {
  const names = list.map((s) => s.name);
  return {
    name: LOAD_SKILL,
    label: t('tool.load'),
    description: 'Load the full instructions of a skill listed under "Skills".',
    // No enum of the names: the definition stays the same when a skill is added (prompt cache); a name there is not is
    // refused with the names there are
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: 'The skill name exactly as listed.' } },
      required: ['name']
    },
    risk: 'read',
    parallel: true,
    summarize: (i) => i.name,
    prepare(raw) {
      const name = (raw as { name?: unknown })?.name;
      if (typeof name !== 'string' || !name) throw new TranslatedError(() => t('tool.missingName'));
      return { name };
    },
    async execute({ name }) {
      const s = list.find((x) => x.name === name);
      if (!s) throw unknownSkill(name, names);
      const own = await files(s.id);
      // After the instructions, so the model knows what the skill has, at the paths file tools take
      const lines = own.slice(0, LISTED_FILES).map((f) => `- ${skillPath(s.name, f.path)} (${isTextMime(f.mime) ? '' : `binary: ${f.mime}, `}${f.bytes} bytes)`);
      const more = own.length > LISTED_FILES ? `\n[${own.length - LISTED_FILES} more; ${listStep(skillPath(s.name, ''))} lists them all]` : '';
      const listed = own.length ? `\n\nFiles in ${skillPath(s.name, '')} (${own.length}; read with read_file, change with edit_file, run a .js with run_javascript):\n${lines.join('\n')}${more}` : '';
      return { content: skillBlock(s) + listed, details: { name: s.name, chars: s.body.length } };
    }
  };
}
