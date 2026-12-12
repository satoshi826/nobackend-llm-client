import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { loadedSkills, parseSkillMd, serializeSkillMd, skillCatalog, skillMdFor, validateSkill, withAttachedSkills } from './skill';
import { makeSkillTool } from '../../features/skills/tools';
import { setLang } from '../i18n';
import { buildRequestMessages, registerMessageTransform } from '../chat/request';
import { skillsTransform } from '../../features/skills/transform';

registerMessageTransform(skillsTransform);
import type { MessageRecord, Skill } from '../db/schema';
import { db } from '../db/schema';
import { exportBackup, importAll, validate } from '../db/export';
import type { Part, ToolState } from '../providers/types';
import type { ToolContext } from '../tools/types';
import { fieldsOf, listOf } from '../parse';

const ctx: ToolContext = { signal: new AbortController().signal, toolCallId: 't', transport: { fetch: () => Promise.reject(new Error('no network')) }, authFor: () => undefined };

/** The text of a text part; a part of another kind fails the test */
function textOf(p: Part | undefined): string {
  if (p?.type !== 'text') throw new Error(`not a text part: ${JSON.stringify(p)}`);
  return p.text;
}

describe('SKILL.md', () => {
  it('reads name, description and body (Claude format)', () => {
    const s = parseSkillMd(`---\nname: pdf-summary\ndescription: Summarize PDFs. Use when the user shares a PDF.\nlicense: MIT\n---\n\n# PDF summary\n\n1. Read it\n`);
    expect(s).toEqual({ name: 'pdf-summary', description: 'Summarize PDFs. Use when the user shares a PDF.', body: '# PDF summary\n\n1. Read it', modelInvocable: true, frontmatter: 'license: MIT' });
  });
  it('keeps keys it does not read as written, nested ones included, and writes them back', () => {
    const md = '---\nname: forms\nallowed-tools: Read, Bash\nmetadata:\n  version: "1.2"\n  tags:\n    - pdf\ndescription: |\n  Fill forms.\n---\nDo it.\n';
    const s = parseSkillMd(md);
    expect(s).toMatchObject({ name: 'forms', description: 'Fill forms.', body: 'Do it.' });
    expect(s.frontmatter).toBe('allowed-tools: Read, Bash\nmetadata:\n  version: "1.2"\n  tags:\n    - pdf');
    expect(parseSkillMd(serializeSkillMd(s))).toEqual(s);
  });
  it('handles quotes, folded blocks, BOM, CRLF and disable-model-invocation', () => {
    const md = '﻿---\r\nname: "deploy"\r\ndescription: >\r\n  Deploy the app.\r\n  Only when asked.\r\ndisable-model-invocation: true\r\n---\r\nRun it.\r\n';
    const s = parseSkillMd(md);
    expect(s.name).toBe('deploy');
    expect(s.description).toBe('Deploy the app. Only when asked.');
    expect(s.body).toBe('Run it.');
    expect(s.modelInvocable).toBe(false);
  });
  it('rejects files without frontmatter', () => {
    expect(() => parseSkillMd('# just markdown')).toThrow();
  });
  it('round-trips through serialize', () => {
    const d = { name: 'x-y', description: 'Says "hi": always', body: '## Steps\n- a', modelInvocable: false };
    expect(parseSkillMd(serializeSkillMd(d))).toEqual(d);
  });
  it('validates names and required fields', () => {
    const ok = { name: 'code-review', description: 'd', body: 'b', modelInvocable: true };
    expect(validateSkill(ok)).toBeNull();
    expect(validateSkill({ ...ok, name: 'Code Review' })).not.toBeNull();
    expect(validateSkill({ ...ok, name: '-x' })).not.toBeNull();
    expect(validateSkill({ ...ok, description: ' ' })).not.toBeNull();
    expect(validateSkill({ ...ok, body: '' })).not.toBeNull();
  });
});

describe('skills sent to the model', () => {
  it('catalog lists only names and descriptions', () => {
    const cat = skillCatalog([{ name: 'a', description: 'does A\nwell' }]);
    expect(cat).toContain('- a: does A well');
    expect(cat).toContain('load_skill');
    expect(cat).toContain('Each skill is the folder /skills/<name>/ (its SKILL.md and files).');
  });
  it('attached skills are prepended to the user message', () => {
    const t = withAttachedSkills('please review', [{ name: 'review', body: 'Check bugs' }]);
    expect(t).toMatch(/^<skill name="review">\nCheck bugs\n<\/skill>/);
    expect(t.endsWith('please review')).toBe(true);
    expect(withAttachedSkills('', [{ name: 'r', body: 'B' }])).not.toContain('---');
  });
  it('buildRequestMessages expands attached skills but keeps the stored message clean', () => {
    const u: MessageRecord = {
      id: 'u',
      conversationId: 'c',
      parentId: null,
      role: 'user',
      parts: [{ type: 'text', text: 'hello' }],
      createdAt: 1,
      status: 'done',
      skills: [{ name: 'greet', body: 'Reply in haiku' }]
    };
    const out = buildRequestMessages([u], '').messages;
    expect(out).toHaveLength(1);
    const text = textOf(out[0]!.parts[0]);
    expect(text).toContain('Reply in haiku');
    expect(text.endsWith('hello')).toBe(true);
    expect(textOf(u.parts[0])).toBe('hello');
  });
  it('load_skill returns the body, or an error listing available skills', async () => {
    const tool = makeSkillTool([{ id: 'a1', name: 'a', body: 'Body A' }], async () => [], ['javascript', 'python']);
    // The names are not in the definition, which stays the same when a skill is added
    expect(tool.parameters).toHaveProperty('properties.name');
    expect(tool.parameters).not.toHaveProperty('properties.name.enum');
    expect(tool.prepare({ name: 'a' })).toEqual({ name: 'a' });
    expect(() => tool.prepare({})).toThrow();
    const ok = await tool.execute({ name: 'a' }, ctx);
    expect(ok.content).toBe('<skill name="a">\nBody A\n</skill>');
    expect(ok.isError).toBeFalsy();
    await expect(tool.execute({ name: 'b' }, ctx)).rejects.toMatchObject({ english: 'There is no skill "b". Available skills: a' });
  });
});

describe('skills in backups', () => {
  const skill = (id: string, name: string): Skill => ({ id, name, description: 'd', body: 'b', modelInvocable: true, createdAt: 1, updatedAt: 1 });
  it('exports skills and skips same-name ones on import', async () => {
    await db().skills.put(skill('s1', 'alpha'));
    const ex = fieldsOf(JSON.parse(await (await exportBackup()).text()));
    expect(listOf(ex.skills).map((s) => fieldsOf(s).name)).toEqual(['alpha']);
    await db().skills.clear();
    await db().skills.put(skill('other', 'alpha'));
    const r = await importAll({ ...ex, skills: [...listOf(ex.skills), skill('s2', 'beta')] });
    expect(r.skills).toBe(1);
    expect((await db().skills.toArray()).map((s) => s.name).sort()).toEqual(['alpha', 'beta']);
  });
  it('drops invalid skills and keeps attached skills on messages', () => {
    const v = validate({
      format: 'nobackend-llm-client/export',
      version: 3,
      conversations: [{ id: 'c', title: 't', createdAt: 1, updatedAt: 1 }],
      messages: [{ id: 'm', conversationId: 'c', role: 'user', parts: [{ type: 'text', text: 'x' }], skills: [{ name: 'a', body: 'B' }, { name: 1 }] }],
      prompts: [],
      skills: [skill('ok', 'fine'), { ...skill('bad', 'Bad Name') }, { id: 'x' }]
    });
    expect(v.skills?.map((s) => s.id)).toEqual(['ok']);
    expect(v.messages[0]!.skills).toEqual([{ name: 'a', body: 'B' }]);
  });
});

describe('skills in a conversation', () => {
  const msg = (o: Partial<MessageRecord>): MessageRecord => ({ id: 'x', conversationId: 'c', parentId: null, role: 'user', parts: [], createdAt: 1, status: 'done', ...o });
  const call = (name: string, input: unknown, state: ToolState = 'output-available') => msg({ role: 'assistant', parts: [{ type: 'tool', toolCallId: 't', name, argsText: '', input, state }] });
  it('counts as loaded a skill picked, loaded with load_skill, or whose SKILL.md a file tool read or wrote', () => {
    expect([...loadedSkills([msg({ skills: [{ name: 'plain', body: 'b' }] })])]).toEqual(['plain']);
    expect([...loadedSkills([call('load_skill', { name: 'notes' })])]).toEqual(['notes']);
    expect([...loadedSkills([call('load_skill', { name: 'notes' }, 'output-error')])]).toEqual([]);
    expect([...loadedSkills([call('read_file', { path: '/skills/notes/SKILL.md' }), call('write_file', { path: '/Skills/new\\skill.md' })])]).toEqual(['notes', 'new']);
    // Another file of a skill, or a SKILL.md elsewhere, is not its instructions
    expect(loadedSkills([call('read_file', { path: '/skills/notes/ref/a.md' }), call('read_file', { path: 'notes/SKILL.md' }), call('preview_page', { path: '/skills/x/SKILL.md' })]).size).toBe(0);
  });
  it('reads a SKILL.md a model wrote only as the skill of its folder', () => {
    setLang('en');
    try {
      expect(skillMdFor('notes', '---\nname: notes\ndescription: Takes notes.\n---\nBody')).toMatchObject({ name: 'notes', description: 'Takes notes.', body: 'Body' });
      expect(() => skillMdFor('notes', 'Body')).toThrow(/enclosed in "---"/);
      expect(() => skillMdFor('notes', '---\nname: notes\n---\nBody')).toThrow(/description/);
      expect(() => skillMdFor('notes', '---\nname: other\ndescription: d\n---\nBody')).toThrow('The name in SKILL.md ("other") must be its folder\'s name, "notes". Only the user renames a skill, in Settings → Skills.');
    } finally {
      setLang('ja');
    }
  });
});
