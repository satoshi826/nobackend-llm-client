// "Use a skill" on a new chat's empty screen: offered while there is a skill to choose (built-in skills can all be off)
import { describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';
import type { Conversation, Skill } from '../../lib/db/schema';

const skills = signal<Skill[]>([]);
vi.mock(import('./state'), async (original) => ({ ...(await original()), allSkills: skills as never }));

const { skillEntry } = await import('./components/Composer');
const conv = { id: 'c' } as Conversation;

describe('the skill entry', () => {
  it('is offered only while there is a skill', () => {
    expect(skillEntry.shown!(conv)).toBe(false);
    skills.value = [{ id: 's', name: 'meeting-notes' } as Skill];
    expect(skillEntry.shown!(conv)).toBe(true);
  });
});
