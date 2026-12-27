// The Shrinkwrap constraint: puts the owner's origin where the modifier would put a vertex there, on another object's
// mesh as its modifiers leave it
import { handIn, moved, shortest, type Task } from './constraints';
import { add, at, dot, invert, length, mul, normalize, normalMatrix, scale, sub, transformDir, transformPoint, turnOf, UP, type Mat4, type Vec3 } from './math';
import { MeshData } from './mesh';
import { shrinkwrap } from './mod-shrinkwrap';
import { evalContext, evaluatedMesh, Settings } from './modifiers';
import { Mesh, Obj } from './scene';
import { TriTree } from './tri-tree';

const origin = (m: Mat4): Vec3 => [at(m, 3), at(m, 7), at(m, 11)];

handIn('SHRINKWRAP', ({ c, m, owner, aim, num, on }: Task) => {
  const target = aim?.obj;
  if (!target || !(target.data instanceof Mesh)) return m;
  const mesh = evaluatedMesh(target, target.data);
  if (!mesh.faceCount) return m;
  const set = (name: string): string => String(c.settings.get(name));
  const [kind, axis] = [set('shrinkwrap_type'), set('project_axis')];
  // An object that stands where the owner does, turned so that the way to project is along its axis, as the modifier asks
  const from = new Obj(null);
  const p = origin(m);
  const along = 'XYZ'.indexOf(axis.slice(-1));
  const turn = turnOf(owner.space(set('project_axis_space')).at);
  from.matrixBasis = moved(axis.startsWith('NEG') ? mul(turn, half((along + 1) % 3)) : turn, p);
  const vertex = new MeshData();
  vertex.addVert(0, 0, 0);
  const landed = (mode: string, offset: number): Vec3 => {
    const settings = new Map<string, unknown>([
      ['target', target], ['wrap_method', kind === 'NEAREST_SURFACE' ? 'NEAREST_SURFACEPOINT' : kind], ['wrap_mode', mode], ['offset', offset],
      ...['X', 'Y', 'Z'].map((x): [string, unknown] => [`use_project_${x.toLowerCase()}`, axis.endsWith(x)]),
      ['use_positive_direction', true], ['use_negative_direction', on('use_project_opposite')],
      ['cull_face', set('cull_face')], ['use_invert_cull', on('use_invert_cull')], ['project_limit', num('project_limit')]
    ]);
    const out = shrinkwrap(vertex, new Settings(settings), { ...evalContext(from), ownMeshOf: () => mesh }, from);
    return transformPoint(from.matrixWorld, out.vert(0));
  };
  const to = moved(m, landed(set('wrap_mode'), num('distance')));
  if (!on('use_track_normal') || kind === 'NEAREST_VERTEX') return to;
  // Where nothing is hit, the owner keeps its turn
  const on0 = landed('ON_SURFACE', 0);
  if (kind === 'PROJECT' && length(sub(on0, p)) === 0) return to;
  const tree = new TriTree(mesh);
  // The face is the one the search itself came to: from where it looks, and what a ray hit
  const local = transformPoint(invert(target.matrixWorld), kind === 'PROJECT' ? on0 : p);
  const { tri, parts } = tree.nearest(local);
  // As Above Surface has it: between the normals of the corners on a flat face, the face's own on a smooth one
  const normals = mesh.vertexNormals();
  const corner = (i: number): Vec3 => normals[at(mesh.loopVert, at(tree.loops, tri * 3 + i))] ?? UP;
  const faced = mesh.sharpFace[at(tree.faceOf, tri)] ? parts.reduce<Vec3>((n, w, i) => add(n, scale(corner(i), w)), [0, 0, 0]) : tree.normal(tri);
  // Its axis turned the shortest way to where the surface under it faces
  const normal = normalize(transformDir(normalMatrix(target.matrixWorld), normalize(faced)));
  const track = set('track_axis');
  const i = 'XYZ'.indexOf(track.slice(-1));
  const way = normalize(scale([at(to, i), at(to, 4 + i), at(to, 8 + i)], track.includes('NEGATIVE') ? -1 : 1));
  // As Blender has it: the normal is taken into the owner's axes and back with its size, which leans it to the longer ones
  const columns = [0, 1, 2].map((k): Vec3 => [at(to, k), at(to, 4 + k), at(to, 8 + k)]);
  const leant = normalize(columns.reduce<Vec3>((n, column) => add(n, scale(column, dot(column, normal))), [0, 0, 0]));
  return moved(mul(shortest(way, leant), to), origin(to));
});

/** Half a turn about an axis */
const half = (k: number): Mat4 => {
  const x = (i: number): number => (i === k ? 1 : -1);
  return [x(0), 0, 0, 0, 0, x(1), 0, 0, 0, 0, x(2), 0, 0, 0, 0, 1];
};
