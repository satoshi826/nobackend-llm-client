// Skills: work instructions made of a name, a description and a body (compatible with SKILL.md of Claude's Agent Skills),
// with the files of their folder beside them (files.ts).
// - the model sees only the list of names and descriptions, and reads the body with the load_skill tool when needed
//   (progressive loading); file tools reach each skill as the folder /skills/<name>/ (lib/model-path.ts)
// - skills the user picks in the input box are sent with their body attached to that message
import type { MessageRecord, Skill } from '../db/schema';
import { formatNumber, TranslatedError } from '../i18n';
import { t } from './messages';
import { skillNameProblem, SKILL_MD } from './files';
import { skillMdOf } from '../model-path';
import { fieldsOf, isOneOf } from '../parse';

export type { Skill } from '../db/schema';

export const DESCRIPTION_MAX = 1024;
export const BODY_MAX = 200_000;

export interface SkillDraft {
  name: string;
  description: string;
  body: string;
  modelInvocable: boolean;
  /** Front matter of a SKILL.md the app does not use (license, allowed-tools, metadata, ...), as written */
  frontmatter?: string;
}

/** Longest front matter kept beside the keys the app reads */
export const FRONTMATTER_MAX = 10_000;

/** Validate the content. Returns a message if there is a problem */
export function validateSkill(s: SkillDraft): string | null {
  const name = skillNameProblem(s.name);
  if (name) return name;
  if (!s.description.trim()) return t('validate.descriptionRequired');
  if (s.description.length > DESCRIPTION_MAX) return t('validate.descriptionTooLong', { max: formatNumber(DESCRIPTION_MAX) });
  if (!s.body.trim()) return t('validate.bodyRequired');
  if (s.body.length > BODY_MAX) return t('validate.bodyTooLong', { max: formatNumber(BODY_MAX) });
  return null;
}

// ---- SKILL.md ----

function unquote(v: string): string {
  const t = v.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(t);
      return typeof parsed === 'string' ? parsed : t.slice(1, -1);
    } catch {
      return t.slice(1, -1);
    }
  }
  if (t.length >= 2 && t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
  return t;
}

/** The keys the app reads from front matter; every other key is kept as written (SkillDraft.frontmatter) */
const KNOWN_KEYS = ['name', 'description', 'disable-model-invocation'] as const;
type KnownKey = (typeof KNOWN_KEYS)[number];

/**
 * Front matter: the values of the keys the app reads (single line, quoted, | and > blocks), and the lines of every other
 * key as they are (with what is nested under it), so nothing in them can break reading or be lost
 */
function parseFrontmatter(src: string): { values: Partial<Record<KnownKey, string>>; rest: string } {
  const values: Partial<Record<KnownKey, string>> = {};
  const rest: string[] = [];
  // Each line with the lines under it: indented, blank, or a list at the key's own indent
  const entries: { line: string; nested: string[] }[] = [];
  for (const line of src.split(/\r?\n/)) {
    const last = entries.at(-1);
    if (last && (/^\s+\S/.test(line) || line.trim() === '' || line.startsWith('- '))) last.nested.push(line);
    else entries.push({ line, nested: [] });
  }
  for (const { line, nested } of entries) {
    const [, key, raw] = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line) ?? [];
    if (key === undefined || raw === undefined) continue;
    if (!isOneOf(KNOWN_KEYS, key)) {
      rest.push(line, ...nested);
      continue;
    }
    const block = /^([|>])[-+]?\s*$/.exec(raw);
    if (block) {
      const body = nested.map((l) => l.trim());
      while (body.length && !body[body.length - 1]) body.pop();
      values[key] = block[1] === '|' ? body.join('\n') : body.join(' ').replace(/\s+/g, ' ').trim();
    } else {
      values[key] = unquote(raw);
    }
  }
  while (rest.at(-1)?.trim() === '') rest.pop();
  return { values, rest: rest.join('\n') };
}

/** Parse a SKILL.md. Throws if there is no front matter */
export function parseSkillMd(text: string): SkillDraft {
  const src = text.replace(/^\uFEFF/, '');
  const [, head, body] = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(src) ?? [];
  if (head === undefined || body === undefined) throw new Error(t('parse.noFrontmatter'));
  const { values: fm, rest } = parseFrontmatter(head);
  return {
    name: (fm.name ?? '').trim(),
    description: (fm.description ?? '').trim(),
    body: body.replace(/^\s*\n/, '').trimEnd(),
    modelInvocable: !/^(true|yes)$/i.test(fm['disable-model-invocation'] ?? ''),
    // Longer than any real one: left out whole (cut, it would no longer be YAML)
    ...(rest && rest.length <= FRONTMATTER_MAX ? { frontmatter: rest } : {})
  };
}

export function serializeSkillMd(s: SkillDraft): string {
  const lines = ['---', `name: ${s.name}`, `description: ${JSON.stringify(s.description)}`];
  if (!s.modelInvocable) lines.push('disable-model-invocation: true');
  if (s.frontmatter) lines.push(s.frontmatter);
  lines.push('---', '', s.body.trimEnd(), '');
  return lines.join('\n');
}

// ---- Skills in a conversation ----

/** The file tools whose success at a skill's SKILL.md means the model has its instructions */
const SKILL_MD_TOOLS = new Set(['read_file', 'write_file', 'edit_file']);

/** Skills the user picked in the input box in this conversation (MessageRecord.skills) */
export const pickedSkills = (messages: readonly MessageRecord[]): Set<string> => new Set(messages.flatMap((m) => (m.role === 'user' ? (m.skills ?? []).map((s) => s.name) : [])));

/**
 * Skills loaded in this conversation: picked in the input box, loaded by the model with load_skill, or whose
 * /skills/<name>/SKILL.md a file tool read or wrote (then it has the instructions)
 */
export function loadedSkills(messages: MessageRecord[]): Set<string> {
  const out = pickedSkills(messages);
  for (const m of messages) {
    for (const p of m.parts) {
      if (p.type !== 'tool' || p.state !== 'output-available') continue;
      const input = fieldsOf(p.input);
      const name = p.name === 'load_skill' ? input.name : SKILL_MD_TOOLS.has(p.name) && typeof input.path === 'string' ? skillMdOf(input.path) : undefined;
      if (typeof name === 'string') out.add(name);
    }
  }
  return out;
}

/**
 * The draft of a SKILL.md a model wrote for the skill whose folder is `name`; throws why it can't be that skill's:
 * no front matter, a field missing or too long, or another name (a skill keeps its folder's name)
 */
export function skillMdFor(name: string, text: string): SkillDraft {
  let d: SkillDraft;
  try {
    d = parseSkillMd(text);
  } catch {
    throw new TranslatedError(() => t('parse.noFrontmatter'));
  }
  const problem = validateSkill(d);
  if (problem) throw new TranslatedError(() => validateSkill(d) ?? problem);
  if (d.name !== name) throw new TranslatedError(() => t('validate.nameIsFolder', { name: d.name, folder: name, md: SKILL_MD }));
  return d;
}

// ---- Text passed to the model ----

/** The skills listed for the model (without bodies), in the note sent with the user's message */
export function skillCatalog(list: Pick<Skill, 'name' | 'description'>[]): string {
  if (!list.length) return '';
  return [
    '## Skills',
    'These skills are step-by-step guides for tasks. When a request matches one, load its instructions with load_skill before you start, and follow them. If none fits, you do not need one. Each skill is the folder /skills/<name>/ (its SKILL.md and files).',
    '',
    ...list.map((s) => `- ${s.name}: ${s.description.replace(/\s+/g, ' ')}`)
  ].join('\n');
}

export function skillBlock(s: { name: string; body: string }): string {
  return `<skill name="${s.name}">\n${s.body.trim()}\n</skill>`;
}

/** Prepend the skills the user picked to that message */
export function withAttachedSkills(text: string, attached: { name: string; body: string }[]): string {
  if (!attached.length) return text;
  const names = attached.map((s) => s.name).join(', ');
  const head = `${attached.map(skillBlock).join('\n\n')}\n\nThe user picked the skills above (${names}). Follow their instructions for the request below.`;
  return text.trim() ? `${head}\n\n---\n\n${text}` : head;
}
