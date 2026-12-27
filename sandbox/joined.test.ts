// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Raycaster, Scene, Vector3, type Material } from 'three';
import { JOINED, joinerOf } from './joined.js';

const shape = new BoxGeometry(1, 1, 1);
const paint = new MeshStandardMaterial();

/** `count` meshes in a row under a parent, 2 m apart */
function row(count: number, material: Material = paint) {
  const parent = new Group();
  const meshes = Array.from({ length: count }, (_, i) => {
    const mesh = new Mesh(shape, material);
    mesh.position.x = 2 + i * 2;
    return mesh;
  });
  parent.add(...meshes);
  const root = new Scene().add(parent);
  const joined = joinerOf(root);
  const update = () => {
    root.updateMatrixWorld(true);
    joined.update();
  };
  update();
  const drawn = () => joined.group.children.filter((x) => x instanceof InstancedMesh);
  /** Where the meshes drawn at once are, in the world */
  const places = () =>
    drawn().flatMap((one) =>
      Array.from({ length: one.count }, (_, i) => {
        const at = new Matrix4();
        one.getMatrixAt(i, at);
        return new Vector3().setFromMatrixPosition(at.premultiply(one.matrixWorld)).x;
      })
    );
  /** The meshes a camera still sees by themselves */
  const alone = () => meshes.filter((m) => m.layers.isEnabled(0));
  return { root, parent, meshes, update, drawn, places, alone };
}

describe('meshes drawn at once', () => {
  it('are those of one shape and material under one parent, where there are many', () => {
    const { drawn, places, alone } = row(40);
    expect(drawn()).toHaveLength(1);
    expect(places()).toEqual(Array.from({ length: 40 }, (_, i) => 2 + i * 2));
    expect(alone()).toHaveLength(0);
    const few = row(20);
    expect(few.drawn()).toHaveLength(0);
    expect(few.alone()).toHaveLength(20);
  });

  it('follow what moves, hides, mirrors and wears something else', () => {
    const { parent, meshes, update, drawn, places, alone } = row(40);
    const [a, b, c, d] = meshes;
    if (!a || !b || !c || !d) throw new Error('no meshes');
    const [before] = drawn();
    a.position.x = -7;
    b.visible = false;
    c.scale.x = -1;
    d.material = new MeshStandardMaterial();
    parent.position.x = 100;
    update();
    expect(drawn()).toEqual([before]);
    expect(places()).toEqual([93, ...Array.from({ length: 36 }, (_, i) => 102 + (i + 4) * 2)]);
    expect(alone()).toEqual([c, d]);
    // As it was
    a.position.x = 2;
    b.visible = true;
    c.scale.x = 1;
    d.material = paint;
    parent.position.x = 0;
    update();
    expect(places()).toHaveLength(40);
    meshes.slice(0, 20).forEach((m) => (m.visible = false));
    update();
    expect(drawn()).toHaveLength(0);
    expect(alone()).toEqual(expect.arrayContaining(meshes.slice(20)));
  });

  it('are not those three.js draws from back to front', () => {
    expect(row(40, new MeshStandardMaterial({ transparent: true })).drawn()).toHaveLength(0);
  });

  it('are the parts of nodes that have several materials too, each part with its like', () => {
    const other = new MeshStandardMaterial();
    const nodes = Array.from({ length: 40 }, (_, i) => {
      const node = new Group().add(new Mesh(shape, paint), new Mesh(shape, other));
      node.position.x = 1 + i;
      return node;
    });
    const root = new Scene().add(new Group().add(...nodes));
    const joined = joinerOf(root);
    root.updateMatrixWorld(true);
    joined.update();
    expect(joined.group.children.map((x) => x instanceof InstancedMesh && [x.count, x.material])).toEqual([[40, paint], [40, other]]);
  });

  it('are hit by a ray as themselves', () => {
    const { root, meshes } = row(40);
    const ray = new Raycaster(new Vector3(8, 0, 5), new Vector3(0, 0, -1));
    ray.layers.enable(JOINED);
    expect(ray.intersectObject(root, true)[0]?.object).toBe(meshes[3]);
  });
});
