import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { parseSkillMd, serializeSkillMd, skillCatalog, unlockedTools, validateSkill, withAttachedSkills } from './skill';
import { makeSaveSkillTool, makeSkillTool } from '../../features/skills/tools';
import { lineDiff } from './diff';
import { buildRequestMessages, registerMessageTransform } from '../chat/request';
import { skillsTransform } from '../../features/skills/transform';

registerMessageTransform(skillsTransform);
import type { MessageRecord, Skill } from '../db/schema';
import { db } from '../db/schema';
import { exportBackup, type ExportFile, importAll, validate } from '../db/export';

const ctx = { signal: new AbortController().signal, transport: { fetch: () => Promise.reject(new Error('no network')) }, authFor: () => undefined } as any;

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
    const out = buildRequestMessages([u], '');
    expect(out).toHaveLength(1);
    const text = (out[0].parts[0] as { text: string }).text;
    expect(text).toContain('Reply in haiku');
    expect(text.endsWith('hello')).toBe(true);
    expect((u.parts[0] as { text: string }).text).toBe('hello');
  });
  it('load_skill returns the body, or an error listing available skills', async () => {
    const tool = makeSkillTool([{ id: 'a1', name: 'a', body: 'Body A' }], async () => []);
    expect((tool.parameters as any).properties.name.enum).toEqual(['a']);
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
    const ex: ExportFile = JSON.parse(await (await exportBackup()).text());
    expect(ex.skills?.map((s) => s.name)).toEqual(['alpha']);
    await db().skills.clear();
    await db().skills.put(skill('other', 'alpha'));
    const r = await importAll({ ...ex, skills: [...ex.skills!, skill('s2', 'beta')] });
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
    expect(v.messages[0].skills).toEqual([{ name: 'a', body: 'B' }]);
  });
});

describe('creating and editing skills from a conversation', () => {
  const list = [{ name: 'skill-creator', allowedTools: ['save_skill'] }, { name: 'plain' }];
  const msg = (o: Partial<MessageRecord>): MessageRecord => ({ id: 'x', conversationId: 'c', parentId: null, role: 'user', parts: [], createdAt: 1, status: 'done', ...o });
  it('unlocks save_skill only after skill-creator is attached or loaded', () => {
    expect(unlockedTools([msg({ skills: [{ name: 'plain', body: 'b' }] })], list).size).toBe(0);
    expect(unlockedTools([msg({ skills: [{ name: 'skill-creator', body: 'b' }] })], list).has('save_skill')).toBe(true);
    const loaded = (state: string) =>
      msg({ role: 'assistant', parts: [{ type: 'tool', toolCallId: 't', name: 'load_skill', argsText: '', input: { name: 'skill-creator' }, state } as any] });
    expect(unlockedTools([loaded('output-available')], list).has('save_skill')).toBe(true);
    expect(unlockedTools([loaded('output-error')], list).size).toBe(0);
  });
  it('save_skill validates, protects built-ins, creates and updates', async () => {
    const saved: { draft: unknown; id?: string }[] = [];
    const existing = new Map([['notes', { id: 'n1', name: 'notes' }], ['skill-creator', { id: 'b', name: 'skill-creator', builtin: true }]]);
    const tool = makeSaveSkillTool({ find: (n) => existing.get(n), files: async () => ({ copied: [], kept: [], removed: [] }), save: async (draft, id) => void saved.push({ draft, id }) });
    expect(() => tool.prepare({ name: 'Bad Name', description: 'd', body: 'b' })).toThrow();
    expect(() => tool.prepare({ name: 'skill-creator', description: 'd', body: 'b' })).toThrow(/組み込み/);
    const input = tool.prepare({ name: ' New-One ', description: ' does x ', body: 'steps' });
    expect(input).toEqual({ name: 'new-one', description: 'does x', body: 'steps', model_invocable: true, files: [], remove: [] });
    expect((await tool.execute(input, ctx)).content).toBe('Created the skill "new-one".');
    const upd = await tool.execute(tool.prepare({ name: 'notes', description: 'd', body: 'b2', model_invocable: false }), ctx);
    expect(upd.content).toContain('Updated the skill');
    expect(saved[1]).toEqual({ draft: { name: 'notes', description: 'd', body: 'b2', modelInvocable: false }, id: 'n1' });
    expect(tool.alwaysAsk?.(input)).toBe(true);
  });
  it('line diff marks added and removed lines', () => {
    expect(lineDiff('a\nb\nc', 'a\nB\nc\nd')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'del', text: 'b' },
      { type: 'add', text: 'B' },
      { type: 'same', text: 'c' },
      { type: 'add', text: 'd' }
    ]);
  });
});
