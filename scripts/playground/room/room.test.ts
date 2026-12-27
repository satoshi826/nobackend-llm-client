import { BufferGeometry, Mesh, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { START, TIMES } from '../state.ts';
import { createRoom } from './index.ts';

describe('the room', () => {
  const room = createRoom('lamps');
  room.follow(START);
  const meshes = room.scene.children.flatMap((child): Mesh<BufferGeometry>[] => (child instanceof Mesh && child.geometry instanceof BufferGeometry ? [child] : []));

  it('has whole numbers and normals of length 1 everywhere', () => {
    for (const mesh of meshes) {
      for (const name of ['position', 'normal', 'uv']) expect(Array.from(mesh.geometry.getAttribute(name).array).every(Number.isFinite), `${mesh.name}: ${name}`).toBe(true);
      const normal = mesh.geometry.getAttribute('normal');
      const one = new Vector3();
      for (let i = 0; i < normal.count; i += 7) expect(Math.abs(one.fromBufferAttribute(normal, i).length() - 1), mesh.name).toBeLessThan(0.01);
    }
  });

  it('gives its lamps’ light once: as points for three.js, by what glows for the path tracer', () => {
    const points = (light: 'lamps' | 'glow') => {
      const one = createRoom(light);
      one.follow({ ...START, ...TIMES.night });
      let sum = 0;
      one.scene.traverse((object) => {
        if ('isPointLight' in object && 'intensity' in object) sum += Number(object.intensity);
      });
      return sum;
    };
    expect(points('lamps')).toBeGreaterThan(0);
    expect(points('glow')).toBe(0);
  });

  it('tells what changed, part by part', () => {
    const before = { ...room.versions };
    room.follow({ ...START, ball: { ...START.ball, position: [0, 1, 0] } });
    expect(room.versions).toEqual({ ...before, places: before.places + 1 });
  });
});
