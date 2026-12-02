// "Choose a working folder" on a new chat's empty screen: offered while the Files tab has a folder, for a chat that has
// none, never for a temporary chat
import { signal } from '@preact/signals';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '../../lib/db/schema';

const folders = signal<string[]>([]);
const dirs = new Map<string, string>();
vi.mock(import('./state'), async (original) => ({ ...(await original()), workDirChoices: folders as never, shownWorkDir: (c: Conversation) => dirs.get(c.id) ?? '' }));

const { workDirEntry } = await import('./components/Composer');
const conv = (o: Partial<Conversation> = {}) => ({ id: 'c', ...o }) as Conversation;

beforeEach(() => {
  folders.value = ['notes/', 'site/'];
  dirs.clear();
});

describe('the working folder entry', () => {
  it('is offered while there is a folder to choose', () => {
    expect(workDirEntry.shown!(conv())).toBe(true);
    folders.value = [];
    expect(workDirEntry.shown!(conv())).toBe(false);
  });

  it('is not offered for a temporary chat, nor for a chat that has a working folder', () => {
    expect(workDirEntry.shown!(conv({ temporary: true }))).toBe(false);
    dirs.set('c', 'notes/');
    expect(workDirEntry.shown!(conv())).toBe(false);
  });
});
