// The page's own look, as the settings give it: its theme, the fonts chosen, and the language its text is in
import { computed, effect } from '@preact/signals';
import { cssFamily } from '../../lib/fonts';
import { settings, uiLang } from '../settings';

/** Dark only for now: the light theme is not offered (the stored setting is kept for when it comes back) */
const DARK_ONLY = true;

/** The document follows the settings from here, each part changed at once and only when its own setting does */
export function showLook() {
  const { documentElement: root } = document;
  const theme = computed(() => settings.value.theme);
  effect(() => {
    const dark = DARK_ONLY || theme.value === 'dark' || (theme.value === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    root.classList.toggle('dark', dark);
  });
  // The chosen families go first in the stacks of the conversation's text and of code (styles.css --font-body, --font-mono)
  for (const [name, setting] of [['--body-font', 'bodyFont'], ['--code-font', 'codeFont']] as const) {
    const family = computed(() => settings.value[setting]);
    effect(() => {
      if (family.value) root.style.setProperty(name, cssFamily(family.value));
      else root.style.removeProperty(name);
    });
  }
  effect(() => {
    root.lang = uiLang.value;
  });
}
