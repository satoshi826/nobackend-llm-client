// What an instance shows, and instances made of a list of references
import { Geo, Instances, type InstanceRef } from './set';
import type { Env } from './tree';

export function instancesOf(refs: InstanceRef[], index: Int32Array, transforms: Float32Array): Instances {
  return new Instances(refs, index.length, new Map([['.reference_index', { t: 'INT', domain: 'INSTANCE', a: index }], ['instance_transform', { t: 'MATRIX', domain: 'INSTANCE', a: transforms }]]));
}

/** What an instance shows: its geometry, an object's, or a collection's objects where they stand */
export function shownBy(env: Env, ref: InstanceRef): Geo {
  if ('geometry' in ref) return ref.geometry;
  if ('object' in ref) return env.geometryOf(ref.object);
  const objects = env.objectsOf(ref.collection);
  const transforms = new Float32Array(objects.length * 16);
  objects.forEach((o, i) => transforms.set(env.matrixOf(o), i * 16));
  return new Geo({ instances: instancesOf(objects.map((object) => ({ object })), Int32Array.from(objects, (_, i) => i), transforms) });
}
