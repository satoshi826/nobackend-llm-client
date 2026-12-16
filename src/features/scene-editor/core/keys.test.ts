import { describe, expect, it } from 'vitest';
import { EXTENSIONS } from '../extensions';
import { keyLabel, keyOf } from './keys';

const press = (key: string, mods: Partial<{ shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean }> = {}) => ({ key, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, ...mods });

describe('keyOf', () => {
  it('reads mod as ⌘ on Apple systems and Ctrl elsewhere', () => {
    expect(keyOf(press('z', { metaKey: true }), true)).toBe('mod+z');
    expect(keyOf(press('z', { ctrlKey: true }), false)).toBe('mod+z');
  });
  it('is nothing with the modifier that is not mod, so Ctrl+F on a Mac does not frame', () => {
    expect(keyOf(press('f', { ctrlKey: true }), true)).toBeNull();
    expect(keyOf(press('f', { metaKey: true }), false)).toBeNull();
  });
  it('writes shift first and undoes the case it gives letters', () => {
    expect(keyOf(press('Z', { shiftKey: true, metaKey: true }), true)).toBe('shift+mod+z');
    expect(keyOf(press('Escape'), true)).toBe('escape');
    expect(keyOf(press(' '), true)).toBe('space');
  });
  it('is nothing for a modifier alone', () => {
    expect(keyOf(press('Shift', { shiftKey: true }), true)).toBeNull();
  });
});

describe('keyLabel', () => {
  it('names a shortcut as each keyboard does', () => {
    expect(keyLabel('shift+mod+z', true)).toBe('⇧⌘Z');
    expect(keyLabel('shift+mod+z', false)).toBe('Ctrl+Shift+Z');
    expect(keyLabel('w', false)).toBe('W');
  });
});

describe('the extensions', () => {
  it('give each shortcut and each command id to one thing', () => {
    const commands = EXTENSIONS.flatMap((x) => [...(x.commands ?? []), ...(x.tools ?? []).map((t) => ({ id: `tool.${t.id}`, keys: [t.key] })), ...(x.modes ?? []).map((m) => ({ id: `mode.${m.id}`, keys: [] }))]);
    const ids = commands.map((c) => c.id);
    const keys = commands.flatMap((c) => c.keys ?? []);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
