// Layout: placing a scene, its camera, light and materials, and rendering it. The editor's first extension; the
// others (animation, modelling) register beside it in extensions/index.ts.
import type { Command, Extension, Hint, Tool } from '../../core/editor';
import { PRESETS } from '../../../../lib/scene/presets';
import { ICONS } from '../../icons';
import { t } from '../../texts';
import { CameraPanel } from './panels/CameraPanel';
import { LightPanel } from './panels/LightPanel';
import { applyLook, MaterialPanel, MATERIAL_FIELDS, shownMaterial } from './panels/MaterialPanel';
import { ObjectPanel } from './panels/ObjectPanel';
import { OutputPanel } from './panels/OutputPanel';
import { ScenePanel } from './panels/ScenePanel';

const hasObjects: Command['when'] = (e) => e.store.scene.value.roots.length > 0;
const hasSelection: Command['when'] = (e) => e.store.selected.value !== null;

const commands: Command[] = [
  { id: 'file.open', title: () => t('cmd.open'), icon: 'folder', keys: ['mod+o'], menu: 'file', run: (e) => e.pick('open') },
  {
    id: 'file.save',
    title: () => t('cmd.save'),
    icon: 'download',
    keys: ['mod+s'],
    menu: 'file',
    when: hasObjects,
    run: async (e) => {
      const file = await e.store.save();
      if (file) e.host.onSave(file, e.store.fileName.value);
    }
  },
  { id: 'add.model', title: () => t('cmd.addModel'), icon: 'upload', menu: 'add', run: (e) => e.pick('add') },
  { id: 'add.plane', title: () => t('cmd.addPlane'), icon: ICONS.plane, menu: 'add', run: (e) => e.store.addShape('plane') },
  { id: 'add.box', title: () => t('cmd.addBox'), icon: ICONS.cube, menu: 'add', run: (e) => e.store.addShape('box') },
  { id: 'add.sphere', title: () => t('cmd.addSphere'), icon: ICONS.sphere, menu: 'add', run: (e) => e.store.addShape('sphere') },
  { id: 'edit.undo', title: () => t('cmd.undo'), icon: ICONS.undo, keys: ['mod+z'], when: (e) => e.store.history.value.past.length > 0, run: (e) => e.store.undo() },
  { id: 'edit.redo', title: () => t('cmd.redo'), icon: ICONS.redo, keys: ['shift+mod+z', 'mod+y'], when: (e) => e.store.history.value.future.length > 0, run: (e) => e.store.redo() },
  {
    id: 'selection.clear',
    title: () => t('cmd.deselect'),
    keys: ['escape'],
    when: (e) => e.store.pickingFocus.value || e.store.selected.value !== null,
    // Picking the focus is let go first, as Esc ends what is under way
    run: (e) => (e.store.pickingFocus.value ? (e.store.pickingFocus.value = false) : e.store.select(null))
  },
  { id: 'object.delete', title: () => t('cmd.delete'), icon: 'trash', keys: ['delete', 'backspace'], when: hasSelection, run: (e) => e.store.selected.value && e.store.remove(e.store.selected.value) },
  { id: 'object.floor', title: () => t('cmd.floor'), icon: 'arrow-down', when: hasSelection, run: (e) => e.store.selected.value && e.store.dropToFloor(e.store.selected.value) },
  { id: 'view.frame', title: () => t('cmd.frame'), icon: ICONS.frame, keys: ['f'], when: hasObjects, run: (e) => e.store.frameSelection() },
  { id: 'view.through', title: () => t('cmd.through'), icon: ICONS.through, on: (e) => e.store.through.value, run: (e) => e.store.lookThrough(!e.store.through.value) },
  { id: 'camera.toView', title: () => t('cmd.shotToView'), icon: ICONS.toView, when: (e) => !e.store.through.value, run: (e) => e.store.shotToView() },
  { id: 'camera.pickFocus', title: () => t('cmd.pickFocus'), icon: ICONS.focus, when: hasObjects, on: (e) => e.store.pickingFocus.value, run: (e) => e.store.pickFocus(!e.store.pickingFocus.value) },
  { id: 'camera.focusTarget', title: () => t('cmd.focusTarget'), icon: ICONS.target, run: (e) => e.store.focusOnTarget() },
  { id: 'light.loadImage', title: () => t('cmd.loadHdr'), icon: 'upload', run: (e) => e.pick('environment') },
  { id: 'render', title: () => t('cmd.render'), icon: ICONS.render, keys: ['mod+enter'], when: (e) => !!e.host.renderer && e.store.scene.value.roots.length > 0, run: (e) => (e.rendering.value = true) },
  { id: 'search', title: () => t('cmd.search'), icon: 'search', keys: ['mod+k'], run: (e) => (e.searching.value = true) },
  // Each preset by name, so the search finds a look ("ガラス") and gives it to the material shown
  ...PRESETS.map(
    (p): Command => ({
      id: `material.${p}`,
      title: () => t('cmd.preset', { name: t(`preset.${p}`) }),
      icon: ICONS.material,
      typed: true,
      when: (e) => !!shownMaterial(e.store),
      run: (e) => {
        const id = shownMaterial(e.store);
        if (id) applyLook(e.store, id, p);
      }
    })
  )
];

const viewHints = (touch: boolean): Hint[] =>
  touch
    ? [
        { press: t('press.tap'), does: t('hint.select') },
        { press: t('press.drag'), does: t('hint.orbit') },
        { press: t('press.pinch'), does: t('hint.zoom') }
      ]
    : [
        { press: t('press.click'), does: t('hint.select') },
        { press: t('press.drag'), does: t('hint.orbit') },
        { press: t('press.wheel'), does: t('hint.zoom') },
        { press: 'F', does: t('hint.frame') }
      ];

const tools: Tool[] = [
  { id: 'select', title: () => t('tool.select'), icon: ICONS.select, key: 'q', gizmo: null, hints: viewHints },
  { id: 'move', title: () => t('tool.move'), icon: ICONS.move, key: 'w', gizmo: 'translate', hints: (touch) => [{ press: t('press.dragArrow'), does: t('hint.move') }, ...viewHints(touch)] },
  { id: 'rotate', title: () => t('tool.rotate'), icon: ICONS.rotate, key: 'e', gizmo: 'rotate', hints: (touch) => [{ press: t('press.dragRing'), does: t('hint.rotate') }, ...viewHints(touch)] },
  { id: 'scale', title: () => t('tool.scale'), icon: ICONS.scale, key: 'r', gizmo: 'scale', hints: (touch) => [{ press: t('press.dragHandle'), does: t('hint.scale') }, ...viewHints(touch)] }
];

export const layout: Extension = {
  id: 'layout',
  commands,
  tools,
  panels: [
    { id: 'scene', title: () => t('panel.scene'), icon: ICONS.scene, view: ScenePanel, pane: true },
    {
      id: 'object',
      title: () => t('panel.object'),
      icon: ICONS.object,
      view: ObjectPanel,
      selection: true,
      fields: () => (['object.position', 'object.rotation', 'object.scale'] as const).map((f) => ({ field: f, title: t(f) }))
    },
    { id: 'material', title: () => t('panel.material'), icon: ICONS.material, view: MaterialPanel, selection: true, fields: () => MATERIAL_FIELDS.map((f) => ({ field: f, title: t(f) })) },
    {
      id: 'camera',
      title: () => t('panel.camera'),
      icon: ICONS.camera,
      view: CameraPanel,
      fields: () => (['camera.focalLength', 'camera.position', 'camera.target', 'camera.blur', 'camera.fStop', 'camera.focusDistance'] as const).map((f) => ({ field: f, title: t(f) }))
    },
    {
      id: 'light',
      title: () => t('panel.light'),
      icon: ICONS.sun,
      view: LightPanel,
      fields: () =>
        (['light.environment', 'light.intensity', 'light.rotation', 'light.sunOn', 'light.azimuth', 'light.elevation', 'light.size', 'light.sunIntensity', 'light.sunColor', 'light.background'] as const).map((f) => ({ field: f, title: t(f) }))
    },
    {
      id: 'output',
      title: () => t('panel.output'),
      icon: ICONS.output,
      view: OutputPanel,
      fields: () => (['output.size', 'output.samples', 'output.bounces', 'output.exposure', 'output.toneMapping'] as const).map((f) => ({ field: f, title: t(f) }))
    }
  ]
};
