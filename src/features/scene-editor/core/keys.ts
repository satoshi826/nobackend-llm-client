// Shortcuts written as text ('w', 'mod+z', 'shift+mod+z', 'delete'): mod is ⌘ on Apple's systems and Ctrl elsewhere.
// One place reads a key press against them, and one writes them for a tooltip or the command search.

export interface KeyPress {
  key: string;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
}

export const isApple = (): boolean => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** The shortcut a press is, in the form commands write theirs ('shift+mod+z'); null for a modifier alone, and with
 *  the modifier that is not mod (Ctrl on Apple's systems, the Windows key elsewhere), which no shortcut has */
export function keyOf(e: KeyPress, apple = isApple()): string | null {
  const key = e.key.toLowerCase();
  if (['shift', 'alt', 'meta', 'control'].includes(key) || (apple ? e.ctrlKey : e.metaKey)) return null;
  const mod = apple ? e.metaKey : e.ctrlKey;
  // Shift changes e.key for letters only by case, which toLowerCase undoes; ⌥ on Apple's keyboards writes other
  // letters, so a shortcut with alt is not given (none is)
  return [e.shiftKey && 'shift', e.altKey && 'alt', mod && 'mod', key === ' ' ? 'space' : key].filter(Boolean).join('+');
}

const NAMES: Record<string, [apple: string, other: string]> = {
  shift: ['⇧', 'Shift'],
  alt: ['⌥', 'Alt'],
  mod: ['⌘', 'Ctrl'],
  delete: ['⌦', 'Delete'],
  backspace: ['⌫', 'Backspace'],
  escape: ['Esc', 'Esc'],
  enter: ['↩', 'Enter'],
  space: ['Space', 'Space']
};

/** A shortcut as the user's keyboard names it: ⇧⌘Z on Apple's systems, Ctrl+Shift+Z elsewhere */
export function keyLabel(shortcut: string, apple = isApple()): string {
  const parts = shortcut.split('+').map((p) => NAMES[p]?.[apple ? 0 : 1] ?? p.toUpperCase());
  if (apple) return parts.join('');
  // Ctrl first, as Windows writes it
  const mod = parts.indexOf('Ctrl');
  if (mod > 0) parts.unshift(...parts.splice(mod, 1));
  return parts.join('+');
}
