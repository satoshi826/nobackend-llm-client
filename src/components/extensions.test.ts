// The ways in a new chat's empty screen offers: those of the add-ons the input box shows, while each can be used
import { afterEach, describe, expect, it } from 'vitest';
import type { Conversation } from '../lib/db/schema';
import { composerAddons, newChatEntries, registerComposerAddon, type ComposerMode } from './extensions';
import { fake } from '../test-fakes';

const conv = (o: Partial<Conversation> = {}) => fake<Conversation>({ id: 'c', ...o });
const run = () => {};
const mode = fake<ComposerMode>({ id: 'image' });

afterEach(() => void composerAddons.splice(0));

describe('the ways in on a new chat', () => {
  it("lists the add-ons' entries in their order, leaving out those that cannot be used now and add-ons without one", () => {
    registerComposerAddon({ id: 'files', entry: { icon: 'paperclip', label: 'Attach a file', run } });
    registerComposerAddon({ id: 'web' });
    registerComposerAddon({ id: 'skills', entry: { icon: 'book', label: 'Use a skill', shown: (c) => !!c.title, run } });
    expect(newChatEntries(conv()).map((e) => e.id)).toEqual(['files']);
    expect(newChatEntries(conv({ title: 'x' })).map((e) => e.id)).toEqual(['files', 'skills']);
  });

  it('offers, while a mode has the input box, only the entries of the add-ons still shown', () => {
    registerComposerAddon({ id: 'media', alwaysShown: true, mode: (c) => (c.imageMode ? mode : null), entry: { icon: 'image', label: 'Create an image', shown: (c) => !c.imageMode, run } });
    registerComposerAddon({ id: 'files', entry: { icon: 'paperclip', label: 'Attach a file', run } });
    expect(newChatEntries(conv()).map((e) => e.id)).toEqual(['media', 'files']);
    expect(newChatEntries(conv({ imageMode: true }))).toEqual([]);
  });
});
