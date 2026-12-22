// The skill tool: load_skill loads the body of a skill listed in the note sent with the user's message, and lists the files of its folder,
// which file tools and the shell reach at /skills/<name>/. It runs entirely in the browser; nothing is sent out
import type { Skill } from '../../lib/db/schema';
import { skillBlock } from '../../lib/skills/skill';
import type { SkillFile } from '../../lib/skills/files';
import { skillPath } from '../../lib/model-path';
import { t as tm } from '../../lib/messages';
import { isTextMime } from '../../lib/paths';
import type { Tool } from '../../lib/tools/types';
import { args, string } from '../../lib/tools/args';
import { t } from './messages';
import { TranslatedError } from '../../lib/i18n';
import { CODE_COMMANDS, type CodeLanguage } from '../../../sandbox/shell-protocol';

export const LOAD_SKILL = 'load_skill';

/** Files of a skill listed at once at most (load_skill's result) */
const LISTED_FILES = 50;

/** The skills there are, for a call that names one there is not */
const unknownSkill = (name: string, names: string[]) =>
  new TranslatedError(() => (names.length ? tm('modelPath.unknownSkill', { name, names: names.join(', ') }) : tm('modelPath.noSkills', { name })));

/** files: a skill's files; languages: those the shell runs code in, which run its scripts */
export function makeSkillTool(list: Pick<Skill, 'id' | 'name' | 'body' | 'builtin'>[], files: (skillId: string) => Promise<SkillFile[]>, languages: CodeLanguage[]): Tool<{ name: string }> {
  const run = languages.map((l) => `\`${CODE_COMMANDS[l]} <path>\``);
  const names = list.map((s) => s.name);
  // No enum of the names: the definition stays the same when a skill is added (prompt cache); a name there is not is
  // refused with the names there are
  const a = args(LOAD_SKILL, { name: string({ description: 'The skill name exactly as listed.' }) });
  return {
    name: LOAD_SKILL,
    label: t('tool.load'),
    description: 'Load the full instructions of a skill listed under "Skills".',
    parameters: a.schema,
    risk: 'read',
    parallel: true,
    summarize: (i) => i.name,
    prepare(raw) {
      const { name } = a.parse(raw);
      if (!name) throw new TranslatedError(() => t('tool.missingName'));
      return { name };
    },
    async execute({ name }) {
      const s = list.find((x) => x.name === name);
      if (!s) throw unknownSkill(name, names);
      const own = await files(s.id);
      // After the instructions, so the model knows what the skill has, at the paths file tools take
      const lines = own.slice(0, LISTED_FILES).map((f) => `- ${skillPath(s.name, f.path)} (${isTextMime(f.mime) ? '' : `binary: ${f.mime}, `}${f.bytes} bytes)`);
      const more = own.length > LISTED_FILES ? `\n[${own.length - LISTED_FILES} more; \`ls -R ${skillPath(s.name, '').slice(0, -1)}\` (bash) lists them all]` : '';
      const listed = own.length ? `\n\nFiles in ${skillPath(s.name, '')} (${own.length}; ${s.builtin ? 'read-only; ' : ''}read with read_file${s.builtin ? '' : ', change with edit_file'}${run.length ? `, run a script with bash: ${run.join(', ')}` : ''}):\n${lines.join('\n')}${more}` : '';
      return { content: skillBlock(s) + listed, details: { name: s.name, chars: s.body.length } };
    }
  };
}
