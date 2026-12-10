import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFile, makeFolder, newFile } from '../lib/db/files';
import { resetCatalog } from '../lib/db/catalog';
import { db, type Conversation } from '../lib/db/schema';
import { AGENTS_MD_MAX, folderInstructions, instructionsFor } from './instructions';
import { textSettings } from './settings';
import { fake } from '../test-fakes';

let n = 0;
async function inFolder(files: Record<string, string>): Promise<Conversation> {
  const workDirId = await makeFolder('trip/');
  for (const [p, t] of Object.entries(files)) await createFile(newFile({ id: `f${++n}`, path: `trip/${p}`, origin: { kind: 'made' }, text: t, by: 'user' }), t);
  return fake<Conversation>({ id: 'c', workDirId });
}

beforeEach(async () => {
  await Promise.all(db().tables.map((t) => t.clear()));
  resetCatalog();
});
afterEach(() => {
  textSettings.value.value = { instructions: '' };
});

describe('the instructions a reply sends', () => {
  it('sends the user’s instructions and the AGENTS.md at the top of the working folder, under a heading naming it', async () => {
    textSettings.value.value = { instructions: '  Answer briefly.\n' };
    const conv = await inFolder({ 'AGENTS.md': '\nUse tabs.\n', 'sub/AGENTS.md': 'Not this one.' });
    expect(await instructionsFor(conv)).toEqual({
      user: 'Answer briefly.',
      folder: "## AGENTS.md\nFrom /user/trip/AGENTS.md: the user's instructions for chats in this working folder.\n\nUse tabs."
    });
  });

  it('sends none when there is no working folder, no AGENTS.md, one of another case, or an empty one', async () => {
    expect(await folderInstructions(fake<Conversation>({ id: 'c' }))).toBe('');
    expect(await folderInstructions(await inFolder({ 'notes.md': 'x' }))).toBe('');
    await Promise.all(db().tables.map((t) => t.clear()));
    resetCatalog();
    expect(await folderInstructions(await inFolder({ 'agents.md': 'Use tabs.' }))).toBe('');
    await Promise.all(db().tables.map((t) => t.clear()));
    resetCatalog();
    expect(await folderInstructions(await inFolder({ 'AGENTS.md': ' \n' }))).toBe('');
  });

  it('cuts a long AGENTS.md at its limit and says so in what is sent', async () => {
    const long = 'a'.repeat(AGENTS_MD_MAX + 500);
    const sent = await folderInstructions(await inFolder({ 'AGENTS.md': long }));
    expect(sent).toContain('a'.repeat(AGENTS_MD_MAX));
    expect(sent).not.toContain('a'.repeat(AGENTS_MD_MAX + 1));
    expect(sent.endsWith(`\n\n[AGENTS.md is cut here: only its first ${AGENTS_MD_MAX} of ${AGENTS_MD_MAX + 500} characters are sent.]`)).toBe(true);
  });
});
