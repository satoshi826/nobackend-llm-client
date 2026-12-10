// "Use a skill" on a new chat's empty screen: offered while there is a skill to choose (built-in skills can all be off)
import { describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';
import type { Conversation, Skill } from '../../lib/db/schema';
import { fake } from '../../test-fakes';

const skills = signal<Skill[]>([]);
vi.mock(import('./state'), async (original) => ({ ...(await original()), allSkills: skills }));

const { skillEntry } = await import('./components/Composer');
const conv = fake<Conversation>({ id: 'c' });

describe('the skill entry', () => {
  it('is offered only while there is a skill', () => {
    expect(skillEntry.shown!(conv)).toBe(false);
    skills.value = [fake<Skill>({ id: 's', name: 'meeting-notes' })];
    expect(skillEntry.shown!(conv)).toBe(true);
  });
});
