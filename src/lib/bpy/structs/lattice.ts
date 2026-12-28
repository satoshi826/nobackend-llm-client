// Lattices and their points
import { isDeformed, moveInner, transformLattice } from '../lattice';
import { LATTICE_INTERPOLATIONS, unsupported, type Lattice, type LatticePoint } from '../scene';
import { bool, int, matrix } from '../values';
import { choice, flag, objects, text, vector, movable, type Prop, type Struct } from './struct';

/** How many points an axis has: a new number puts all of them at rest */
const count = (key: 'pointsU' | 'pointsV' | 'pointsW'): Prop<Lattice> => ({
  get: (o) => o[key],
  set: (o, v, p) => {
    const n = Math.min(64, Math.max(1, int(v, p.what, p.float)));
    if (n === o[key]) return;
    // One that an object has fits them into the unit box; else they are 1 apart
    const used = p.s.blend.objects.some((x) => x.data === o);
    if (used && isDeformed(o)) throw unsupported('Changing the resolution of a lattice with moved points', 'Set points_u, points_v and points_w before moving any point.');
    o[key] = n;
    const counts = [o.pointsU, o.pointsV, o.pointsW];
    for (let a = 0; a < 3; a++) {
      const most = (counts[a] ?? 1) - 1;
      o.step[a] = used && most ? Math.fround(1 / most) : 1;
      o.start[a] = used ? (most ? -0.5 : 0) : -most / 2;
    }
    o.rest();
  }
});

export const latticeStructs = {
  Lattice: movable<Lattice>((b, name) => b.newLattice(name), {
    props: {
      points_u: count('pointsU'),
      points_v: count('pointsV'),
      points_w: count('pointsW'),
      interpolation_type_u: choice('interpolationU', LATTICE_INTERPOLATIONS),
      interpolation_type_v: choice('interpolationV', LATTICE_INTERPOLATIONS),
      interpolation_type_w: choice('interpolationW', LATTICE_INTERPOLATIONS),
      use_outside: {
        get: (o) => o.useOutside,
        set: (o, v, p) => {
          o.useOutside = bool(v, p.what, p.float);
          if (o.useOutside) moveInner(o);
        }
      },
      vertex_group: text('vertexGroup')
    },
    methods: {
      transform: (o, a) => transformLattice(o, matrix(a[0], 'Lattice.transform()'))
    },
    lists: {
      points: (o, p) => objects(o.points, (point) => p.s.ref(point, 'LatticePoint'), undefined, {})
    }
  }),
  LatticePoint: {
    props: {
      co: { get: (o, p) => p.bound('Vector', [...o.co]) },
      co_deform: vector('coDeform'),
      select: flag('select')
    },
    lists: {
      groups: (o, p) => {
        const lt = p.s.blend.lattices.find((l) => l.points.includes(o));
        const i = lt?.points.indexOf(o) ?? -1;
        return objects(lt?.data.groups.filter((g) => (g.w[i] ?? -1) >= 0) ?? [], (g) => (lt ? p.s.ref(lt, 'VertexGroupElement', i, g.id) : null), undefined, {});
      }
    }
  } satisfies Struct<LatticePoint>
};
