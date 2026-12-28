// bmesh.ops.connect_vert_pair: two vertices joined by a straight cut across the faces between them
import { BMVert, type BMEdge, type BMesh, type BMFace } from './bmesh';
import { edgeSplit } from './bmesh-utils';
import { connectVerts } from './connect';
import { add, cross, dot, f32, length, normalize, scale, sub, type Vec3 } from './math';

/** Where the cut meets a face's outline: in a vertex, or in an edge between its ends */
interface Stop {
  on: BMVert | BMEdge;
  co: Vec3;
}
interface Step extends Stop {
  way: number;
  from: Step | undefined;
}
/** A vertex so near to the cut's plane is on it, whatever the mesh's size (measured by halving) */
const NEAR = 1e-4;

/**
 * Cuts from one vertex to the other in the plane through both that stands along their normals, by the shortest way
 * round, and gives the edges of the way, those that were there with them. Without a way nothing is cut
 */
export function connectPair(bm: BMesh, [a, b]: [BMVert, BMVert], notVerts: Set<BMVert>, notFaces: Set<BMFace>): BMEdge[] {
  const line = sub(b.co, a.co);
  const [one, two] = [cross(line, a.normal), cross(line, b.normal)];
  // Of normals that point apart one is turned round, for their sum would be next to nothing
  const both = dot(one, two) < 0 ? sub(one, two) : add(one, two);
  const across = normalize(length(both) > 1e-6 * length(line) ? both : cross(line, square(line)));
  const height = (v: BMVert): number => {
    const h = v === a || v === b ? 0 : dot(sub(v.co, a.co), across);
    return Math.abs(h) <= NEAR ? 0 : h;
  };
  const stopsOf = (f: BMFace): Stop[] => [
    ...f.verts.filter((v) => !height(v)).map((v) => ({ on: v, co: v.co })),
    ...bm.faceEdges(f).flatMap((e) => {
      const [p, q] = [height(e.v1), height(e.v2)];
      return p * q < 0 ? [{ on: e, co: add(scale(e.v1.co, q / (q - p)), scale(e.v2.co, p / (p - q))) }] : [];
    })
  ];
  const nextOf = ({ on, co }: Stop): Stop[] => {
    // Along an edge to any vertex but an excluded one, also beside excluded faces
    const along = on instanceof BMVert ? bm.edgesOfVert(on).map((e) => e.other(on)).filter((v) => !height(v) && !notVerts.has(v)) : [];
    const faces = (on instanceof BMVert ? on.faces : bm.facesOfEdge(on)).filter((f) => !notFaces.has(f));
    // Across a face to the next stop on either side, where that does not leave the face
    const over = faces.flatMap((f) => {
      const ahead = cross(across, bm.calcNormal(f));
      const stops = stopsOf(f).filter((t) => t.on !== on).map((t) => ({ ...t, place: dot(sub(t.co, co), ahead) })).sort((t, u) => t.place - u.place);
      const beside = [stops.findLast((t) => t.place < 0), stops.find((t) => t.place > 0)].flatMap((t) => t ?? []);
      return beside.filter((t) => !(on instanceof BMVert && t.on instanceof BMVert && bm.edgeBetween(on, t.on)) && holds(f, scale(add(co, t.co), 0.5)));
    });
    return [...along.map((v) => ({ on: v, co: v.co })), ...over];
  };

  const done = new Set<BMVert | BMEdge>();
  let open: Step[] = [{ on: a, co: a.co, way: 0, from: undefined }];
  let end: Step | undefined;
  while (open.length && !end) {
    const step = open.reduce((x, y) => (y.way < x.way ? y : x));
    open = open.filter((x) => x !== step);
    if (done.has(step.on)) continue;
    done.add(step.on);
    for (const s of nextOf(step)) if (!done.has(s.on)) open.push({ ...s, way: step.way + length(sub(s.co, step.co)), from: step });
    // The last step does not count for the length, as in Blender
    end = open.find((s) => s.on === b);
  }
  const walked: BMEdge[] = [];
  for (let s = end; s?.from; s = s.from) {
    const e = s.on instanceof BMVert && s.from.on instanceof BMVert && bm.edgeBetween(s.on, s.from.on);
    if (e) walked.push(e);
  }
  const path: BMVert[] = [];
  for (let s = end; s; s = s.from) {
    if (s.on instanceof BMVert) path.push(s.on);
    else path.push(edgeSplit(s.on, s.on.v1, f32(height(s.on.v1) / (height(s.on.v1) - height(s.on.v2)))).vert);
  }
  // In the order of the mesh, which numbers what is made
  const made = path.length ? connectVerts(bm, path.sort((x, y) => x.slot - y.slot), notFaces, true) : [];
  return [...new Set([...made, ...walked])];
}

/** The vector square to a line that Vector.orthogonal gives, for vertices without a normal beside it */
function square(line: Vec3): Vec3 {
  const sizes = line.map(Math.abs);
  const most = sizes.lastIndexOf(Math.max(...sizes));
  const rest = -line.reduce((sum, x, i) => (i === most ? sum : sum + x), 0);
  const large = line[most] ?? 0;
  return [most === 0 ? rest : large, most === 1 ? rest : large, most === 2 ? rest : large];
}

/** Whether a point near a face lies in its outline, as seen along its normal */
function holds(f: BMFace, p: Vec3): boolean {
  const normal = f.bm.calcNormal(f);
  const x = normalize(cross(normal, Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const y = cross(normal, x);
  const flat = f.verts.map((v) => [dot(sub(v.co, p), x), dot(sub(v.co, p), y)] as const);
  return flat.filter(([u, v], i) => {
    const [s, t] = flat.at(i - 1) ?? [0, 0];
    return v > 0 !== t > 0 && u + ((s - u) * v) / (v - t) > 0;
  }).length % 2 === 1;
}
