// What Blender 5.3 starts with (--factory-startup): the default cube, light and camera in "Collection", or with
// use_empty nothing but the scene
import { f32v } from './math';
import { BMesh } from './bmesh';
import { Blend, Mesh } from './scene';

/** The default cube's faces: their corners, and where the square each has in the UV map starts */
const CUBE_FACES: [string, number, number][] = [['0462', 0.625, 0.5], ['3267', 0.375, 0.75], ['7645', 0.375, 0], ['5137', 0.125, 0.5], ['1023', 0.375, 0.5], ['5401', 0.375, 0.25]];

export function factorySettings(empty: boolean): Blend {
  const b = new Blend();
  if (empty) return b;
  // The factory world: a darker grey, its output node first
  const world = b.newWorld('World');
  const c = 0.05087608844041824;
  world.color = f32v([c, c, c]);
  world.nodesName = 'Shader Nodetree';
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
  const corners = [1, -1].flatMap((x) => [1, -1].flatMap((y) => [1, -1].map((z) => bm.newVert([x, y, z]))));
  const pick = (vs: string) => vs.split('').flatMap((i) => corners[Number(i)] ?? []);
  for (const e of ['57', '15', '01', '76', '23', '45', '26', '02', '73', '64', '40', '31']) {
    const [v, w] = pick(e);
    if (v && w) bm.newEdge(v, w);
  }
  for (const [vs, u, v] of CUBE_FACES) bm.newFace(pick(vs)).uv.set('UVMap', [u, v, u + 0.25, v, u + 0.25, v + 0.25, u, v + 0.25]);
  const me: Mesh = b.newMesh('Cube');
  for (const x of [...bm.verts.all, ...bm.edges.all, ...bm.faces.all]) x.select = true;
  me.data = bm.toMesh();
  me.data.sharpFace.fill(1);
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
  coll.objects.push(cube, light, cam);
  b.scene.camera = cam;
  b.viewLayer.selected.add(cube);
  b.viewLayer.active = cube;
  return b;
}
