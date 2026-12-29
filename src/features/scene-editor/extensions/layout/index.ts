// Layout: placing a scene, its camera, light and materials, and rendering it. The editor's first extension; the
// others (animation, modelling) register beside it in extensions/index.ts.
import type { Command, Extension, Hint, Tool } from '../../core/editor';
import { PRESETS } from '../../../../lib/scene/presets';
import { added, NOTHING } from '../../../../lib/scene/selection';
import { carriesMesh, skeletonOf } from '../../../../lib/scene/skeleton';
import { ICONS } from '../../icons';
import { download } from '../../RenderView';
import { t } from '../../texts';
import { CameraPanel } from './panels/CameraPanel';
import { LightPanel } from './panels/LightPanel';
import { applyLook, MaterialPanel, MATERIAL_FIELDS, shownMaterial } from './panels/MaterialPanel';
import { ObjectPanel } from './panels/ObjectPanel';
import { OutputPanel } from './panels/OutputPanel';
import { ScenePanel } from './panels/ScenePanel';
import { boxSelect } from './tools/box';
import { transform } from './tools/transform';

const hasObjects: Command['when'] = (e) => e.store.scene.value.roots.length > 0;
const hasSelection: Command['when'] = (e) => e.store.selection.value.ids.length > 0;

const commands: Command[] = [
  { id: 'file.open', title: () => t('cmd.open'), icon: 'folder', keys: ['mod+o'], menu: 'file', run: async (e) => ((await e.host.file?.mayLeave()) ?? true) && e.pick('open') },
  {
    id: 'file.save',
    title: () => t('cmd.save'),
    icon: 'check',
    keys: ['mod+s'],
    menu: 'file',
    when: (e) => e.host.file?.unsaved.value ?? hasObjects(e),
    run: async (e) => {
      if (e.host.file) return e.host.file.save();
      const blob = await e.store.save();
      if (blob) download(blob, e.store.fileName.value);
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
    when: (e) => !!e.drag.value || e.store.pickingFocus.value || e.store.selection.value.ids.length > 0,
    // Esc ends what is under way first: a drag (taken back), then picking the focus; else the selection
    run: (e) => {
      if (e.drag.value) e.drag.value.cancel();
      else if (e.store.pickingFocus.value) e.store.pickingFocus.value = false;
      else e.store.select(null);
    }
  },
  { id: 'selection.all', title: () => t('cmd.selectAll'), keys: ['mod+a'], when: hasObjects, run: (e) => e.store.setSelection(added(NOTHING, e.store.state.roots)) },
  {
    id: 'selection.bones',
    title: () => t('cmd.selectBones'),
    icon: ICONS.bone,
    when: (e) => skeletonOf(e.store.scene.value, e.store.selection.value.ids).length > 0,
    run: (e) => e.store.setSelection(added(NOTHING, skeletonOf(e.store.state, e.store.selection.value.ids)))
  },
  // A bone goes only with the mesh that hangs on it
  { id: 'object.delete', title: () => t('cmd.delete'), icon: 'trash', keys: ['delete', 'backspace'], when: (e) => hasSelection(e) && !carriesMesh(e.store.scene.value, e.store.selection.value.ids), run: (e) => e.store.remove(e.store.selection.value.ids) },
  { id: 'object.floor', title: () => t('cmd.floor'), icon: 'arrow-down', when: hasSelection, run: (e) => e.store.dropToFloor(e.store.selection.value.ids) },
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
        { press: t('press.shiftClick'), does: t('hint.extend') },
        { press: t('press.drag'), does: t('hint.orbit') },
        { press: t('press.wheel'), does: t('hint.zoom') },
        { press: 'F', does: t('hint.frame') }
      ];

/** With a tool that takes every drag: the view turns with the middle button; a finger has none, so the view stays */
const boxHints = (touch: boolean): Hint[] =>
  touch
    ? [
        { press: t('press.drag'), does: t('hint.box') },
        { press: t('press.tap'), does: t('hint.select') }
      ]
    : [
        { press: t('press.drag'), does: t('hint.box') },
        { press: t('press.shiftClick'), does: t('hint.extend') },
        { press: t('press.middleDrag'), does: t('hint.orbit') },
        { press: t('press.wheel'), does: t('hint.zoom') }
      ];

const tools: Tool[] = [
  { id: 'select', title: () => t('tool.select'), icon: ICONS.select, key: 'q', hints: viewHints },
  { id: 'box', title: () => t('tool.box'), icon: ICONS.box, key: 'b', view: boxSelect, hints: boxHints },
  { id: 'move', title: () => t('tool.move'), icon: ICONS.move, key: 'w', view: transform('translate'), hints: (touch) => [{ press: t('press.dragArrow'), does: t('hint.move') }, ...viewHints(touch)] },
  { id: 'rotate', title: () => t('tool.rotate'), icon: ICONS.rotate, key: 'e', view: transform('rotate'), hints: (touch) => [{ press: t('press.dragRing'), does: t('hint.rotate') }, ...viewHints(touch)] },
  { id: 'scale', title: () => t('tool.scale'), icon: ICONS.scale, key: 'r', view: transform('scale'), hints: (touch) => [{ press: t('press.dragHandle'), does: t('hint.scale') }, ...viewHints(touch)] }
];

export const layout: Extension = {
  id: 'layout',
  commands,
  tools,
  modes: [{ id: 'layout', title: () => t('mode.layout'), icon: ICONS.layout }],
  panels: [
    { id: 'scene', title: () => t('panel.scene'), icon: ICONS.scene, view: ScenePanel, pane: true },
    {
      id: 'object',
      title: () => t('panel.object'),
      icon: ICONS.object,
      view: ObjectPanel,
      selection: true,
      fields: () => (['object.position', 'object.rotation', 'object.scale', 'object.visible'] as const).map((f) => ({ field: f, title: t(f) }))
    },
    { id: 'material', title: () => t('panel.material'), icon: ICONS.material, view: MaterialPanel, selection: true, fields: () => MATERIAL_FIELDS.map((f) => ({ field: f, title: t(f) })) },
    {
      id: 'camera',
      title: () => t('panel.camera'),
      icon: ICONS.camera,
      view: CameraPanel,
      fields: () => (['camera.focalLength', 'camera.position', 'camera.target', 'camera.blur', 'camera.fStop', 'camera.focusOn', 'camera.focusDistance'] as const).map((f) => ({ field: f, title: t(f) }))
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
