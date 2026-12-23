// What Blender 5.3 starts with (--factory-startup): the default cube, light and camera in "Collection", or with
// use_empty nothing but the scene
import { f32v, identity } from './math';
import { BMesh } from './bmesh';
import { createCube } from './primitives';
import { Blend, Mesh } from './scene';

export function factorySettings(empty: boolean): Blend {
  const b = new Blend();
  if (empty) return b;
  // The factory world: a darker grey, its output node first
  const world = b.newWorld('World');
  const c = 0.05087608844041824;
  world.color = f32v([c, c, c]);
  world.nodes.reverse();
  world.nodes[1]?.inputs.set('Color', f32v([c, c, c, 1]));
  b.scene.world = world;
  const coll = b.newCollection('Collection');
  b.scene.collection.children.push(coll);
  b.activeCollection = coll;
  // The grease pencil material the startup file has
  b.newMaterial('Dots Stroke');
  const mat = b.newMaterial('Material');
  const bm = new BMesh();
  bm.uvLayers.push('UVMap');
  createCube(bm, identity(), 2, true);
  const me: Mesh = b.newMesh('Cube');
  me.data = bm.toMesh();
  me.data.sharpFace = me.data.sharpFace.map(() => true);
  me.materials = [mat];
  const cube = b.newObject('Cube', me);
  const light = b.newObject('Light', b.newLight('Light', 'POINT'));
  const ld = light.data;
  if (ld && 'energy' in ld) {
    ld.energy = 1000;
    ld.shadowSoftSize = Math.fround(0.1);
  }
  light.location = [4.076245307922363, 1.0054539442062378, 5.903861999511719];
  light.rotationEuler = [0.6503279805183411, 0.055217113345861435, 1.8663908243179321];
  const camData = b.newCamera('Camera');
  camData.clipEnd = 100;
  camData.orthoScale = Math.fround(7.314285755157471);
  const cam = b.newObject('Camera', camData);
  cam.location = [7.358891487121582, -6.925790786743164, 4.958309173583984];
  cam.rotationEuler = [1.1093189716339111, 0, 0.8149281740188599];
  coll.objects.push(cam, cube, light);
  b.scene.camera = cam;
  b.viewLayer.selected.add(cube);
  b.viewLayer.active = cube;
  return b;
}
