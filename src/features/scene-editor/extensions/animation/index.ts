// Animation: keys over time, a timeline under the view, the scene shown at a frame (which Render draws), and a video of it.
// What is here is what the command search and the menus list; the timeline and the code that animates load when the
// mode first opens (timeline.tsx).
import type { Command, Editor, Extension } from '../../core/editor';
import { EASES } from '../../../../lib/scene/model';
import { ICONS } from '../../icons';
import { EASE_ICONS, EASE_NAMES } from '../../labels';
import { t } from '../../texts';

const inMode: Command['when'] = (e) => e.mode.value === 'animation';
/** The timeline of an editor, loaded (and the mode's view with it) the first time */
const timeline = async (e: Editor) => (await import('./timeline')).timelineOf(e);

const commands: Command[] = [
  { id: 'anim.video', title: () => t('cmd.video'), icon: 'video', menu: 'file', when: (e) => !!e.host.video && e.store.scene.value.roots.length > 0, run: (e) => (e.filming.value = true) },
  { id: 'anim.play', title: () => t('cmd.play'), icon: 'play', keys: ['space'], when: inMode, run: async (e) => (await timeline(e)).toggle() },
  { id: 'anim.key', title: () => t('cmd.key'), icon: ICONS.key, keys: ['i'], when: inMode, run: async (e) => (await timeline(e)).keySelection() },
  { id: 'anim.autoKey', title: () => t('cmd.autoKey'), when: inMode, on: (e) => e.store.autoKey.value, run: (e) => (e.store.autoKey.value = !e.store.autoKey.value) },
  { id: 'anim.toStart', title: () => t('cmd.toStart'), icon: ICONS.toStart, when: inMode, run: (e) => e.store.seek(0) },
  { id: 'anim.toEnd', title: () => t('cmd.toEnd'), icon: ICONS.toEnd, when: inMode, run: async (e) => (await timeline(e)).toEnd() },
  { id: 'anim.prevKey', title: () => t('cmd.prevKey'), when: inMode, run: async (e) => (await timeline(e)).stepKey(-1) },
  { id: 'anim.nextKey', title: () => t('cmd.nextKey'), when: inMode, run: async (e) => (await timeline(e)).stepKey(1) },
  ...EASES.map((ease): Command => ({ id: `anim.ease.${ease}`, title: () => t('anim.easingNow', { name: t(EASE_NAMES[ease]) }), icon: EASE_ICONS[ease], typed: true, when: inMode, run: async (e) => (await timeline(e)).ease(ease) }))
];

export const animation: Extension = {
  id: 'animation',
  commands,
  modes: [{ id: 'animation', title: () => t('mode.animation'), icon: ICONS.animation, docked: true, load: async (e) => (await import('./timeline')).open(e) }]
};
