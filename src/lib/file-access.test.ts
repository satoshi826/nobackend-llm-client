import { afterAll, describe, expect, it } from 'vitest';
import { setLang, TranslatedError } from './i18n';
import { accessNote, allows, cellOf, checkAccess, FILE_OPS, moveOp, RELATIONS } from './file-access';
import { messageOf } from './parse';

afterAll(() => setLang('ja'));

/** What a call gets for a cell: allow, ask, or the English refusal */
function outcome(fn: () => unknown): string {
  try {
    return String(fn());
  } catch (e) {
    if (!(e instanceof TranslatedError)) throw e;
    return e.english;
  }
}

describe('the table of what a model may do to a file', () => {
  it('is, row by row (a changed cell shows here)', () => {
    const rows = RELATIONS.map((r) => `${r.padEnd(8)} ${FILE_OPS.map((op) => cellOf(r, op).padEnd(14)).join(' ')}`.trimEnd());
    expect([`${''.padEnd(8)} ${FILE_OPS.map((op) => op.padEnd(14)).join(' ')}`.trimEnd(), ...rows].join('\n')).toBe(
      [
        '         read           write          rename         moveIn         delete         page',
        'work     allow          allow          allow          allow          askDelete      allow',
        'agentsMd allow          ask            ask            ask            ask            allow',
        'own      allow          ownStays       ownStays       allow          askDelete      ownStays',
        'attached allow          attached       attached       attached       attachedDelete attached',
        'skill    allow          ask            ask            crossMove      ask            page',
        'skillMd  allow          ask            skillMd        crossMove      skillMd        page',
        'builtin  allow          builtin        builtin        crossMove      builtin        page'
      ].join('\n')
    );
  });

  it('never deletes without asking until the user lets it, lets every file be read, and keeps attached and built-in files read-only', () => {
    for (const r of RELATIONS) {
      expect(cellOf(r, 'delete')).not.toBe('allow');
      expect(cellOf(r, 'read')).toBe('allow');
    }
    // Only a delete in the working folder or of the conversation's own files may go without asking (the trash keeps it):
    // a skill's files and an AGENTS.md change only as the user sees it, every time
    expect(RELATIONS.filter((r) => FILE_OPS.some((op) => cellOf(r, op) === 'askDelete'))).toEqual(['work', 'own']);
    for (const r of RELATIONS) for (const op of FILE_OPS) if (cellOf(r, op) === 'askDelete') expect(op).toBe('delete');
    for (const r of ['attached', 'builtin'] as const) for (const op of FILE_OPS) expect(allows(r, op)).toBe(op === 'read');
    // Pages open only in the working folder
    for (const r of RELATIONS) expect(allows(r, 'page')).toBe(r === 'work' || r === 'agentsMd');
    // An AGENTS.md is changed, renamed or deleted only as the user sees it, every time
    for (const op of FILE_OPS) expect(cellOf('agentsMd', op)).toBe(op === 'read' || op === 'page' ? 'allow' : 'ask');
  });

  it('refuses with a text in every language that names the path; asks only where a tool can show the change', () => {
    for (const lang of ['ja', 'en', 'zh'] as const) {
      setLang(lang);
      for (const r of RELATIONS)
        for (const op of FILE_OPS) {
          const cell = cellOf(r, op);
          if (cell === 'allow' || cell === 'ask' || cell === 'askDelete') {
            expect(checkAccess(r, op, '/x/y.md')).toBe(cell);
            if (cell !== 'allow') expect(() => checkAccess(r, op, '/x/y.md', { canAsk: false })).toThrow(/\/x\/y\.md/);
            continue;
          }
          let message = '';
          try {
            checkAccess(r, op, '/x/y.md');
          } catch (e) {
            message = messageOf(e);
          }
          expect(message, `${lang} ${r} ${op}`).not.toMatch(/^access\./);
          // The skill's own refusal names no file: only the user renames or deletes a skill
          if (cell !== 'skillMd') expect(message, `${lang} ${r} ${op}`).toContain('/x/y.md');
        }
    }
  });

  it('takes a move within one place as a rename, one into the working folder as a move in, and copies the rest', () => {
    for (const to of RELATIONS) expect(moveOp(to, true, 'a')).toBe('rename');
    expect(moveOp('work', false, 'a')).toBe('moveIn');
    expect(moveOp('agentsMd', false, 'a')).toBe('moveIn');
    for (const to of ['skill', 'skillMd'] as const) expect(outcome(() => moveOp(to, false, '/attachments/a.png'))).toMatch(/^`mv` moves a file within .*To put "\/attachments\/a\.png" elsewhere, `cp` it/);
  });

  it('marks in listings only the files that differ from their place', () => {
    expect(RELATIONS.map((r) => accessNote(r))).toEqual([
      undefined,
      'instructions for chats in its folder: changing it asks the user',
      'from this chat: move it into the working folder to change it',
      'attached from elsewhere: read-only, copy it to change it',
      undefined,
      undefined,
      'read-only'
    ]);
  });
});
