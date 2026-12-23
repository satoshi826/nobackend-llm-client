// What the screen does with skills: those attached to the open conversation's next message, and downloading one
import { computed } from '@preact/signals';
import type { Skill } from '../../lib/db/schema';
import { listSkillFiles, readSkillFileData } from '../../lib/db/skills';
import { SKILL_MD } from '../../lib/skills/files';
import { serializeSkillMd } from '../../lib/skills/skill';
import { changeDraft } from '../../state/drafts';
import { currentConv, currentDraft } from '../../state/screen/open';
import { picked } from './state';

/** The same while the draft's text changes */
const attachedNow = computed(() => currentDraft.value.skills);
/** Skills attached to the open conversation's next message */
export const attachedSkills = computed(() => picked(attachedNow.value));
async function skillFileData(f: { id: string; path: string }): Promise<Blob> {
  const data = await readSkillFileData(f.id);
  if (!data) throw new Error(`The data of ${f.path} is missing`);
  return data;
}

/** Download a skill: its SKILL.md alone, or with files a zip of its folder (named after it, as Claude's skills are) */
export async function downloadSkill(s: Skill) {
  const files = await listSkillFiles(s.id);
  const md = new Blob([serializeSkillMd(s)], { type: 'application/octet-stream' });
  const blob = files.length
    ? await (await import('../../lib/zip')).zip([{ name: `${s.name}/${SKILL_MD}`, data: md }, ...(await Promise.all(files.map(async (f) => ({ name: `${s.name}/${f.path}`, data: await skillFileData(f) }))))])
    : md;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = files.length ? `${s.name}.zip` : `${s.name}.SKILL.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Attach a skill to the open conversation's next message, or take it off */
export function toggleAttachedSkill({ id, name }: Skill) {
  changeDraft(currentConv.peek().id, ({ skills = [], ...d }) => ({ ...d, skills: skills.some((s) => s.id === id) ? skills.filter((s) => s.id !== id) : [...skills, { id, name }] }));
}
