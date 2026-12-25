// Metaballs and their elements
import { normalizeQuat } from '../math';
import { agree, transformMeta } from '../metaball';
import { BpyError, META_TYPES, META_UPDATES, newMetaElement, type MetaBall, type MetaElement } from '../scene';
import { ASSIGN, enumOf, matrix, pyType, refOf, vec4 } from '../values';
import { materials } from './material';
import { choice, datablock, flag, float, objects, vector, type Place, type Prop, type Props, type Struct } from './struct';

/** Changes to these reach the other objects of the family too */
const shared = <T>(props: Props<T>, dataOf: (o: T, p: Place) => MetaBall | undefined): Props<T> =>
  Object.fromEntries(
    Object.entries(props).map(([k, prop]): [string, Prop<T>] => [
      k,
      {
        ...prop,
        set: (o, v, p) => {
          prop.set?.(o, v, p);
          const data = dataOf(o, p);
          if (data) agree(data, p.s.blend);
        }
      }
    ])
  );

export const metaballStructs = {
  MetaBall: datablock<MetaBall>((b, name) => b.newMetaBall(name), {
    props: shared<MetaBall>({
      resolution: float('resolution', Math.fround(0.005), 10000),
      render_resolution: float('renderResolution', Math.fround(0.005), 10000),
      threshold: float('threshold', 0, 5),
      update_method: choice('updateMethod', META_UPDATES)
    }, (o) => o),
    methods: {
      transform: (o, a) => transformMeta(o, matrix(a[0], 'MetaBall.transform()'))
    },
    lists: {
      materials: (o, p) => materials(p, o),
      elements: (o, p) => {
        const ref = (e: MetaElement) => p.s.ref(e, 'MetaElement');
        return objects(o.elements, ref, undefined, {
          active: () => null,
          new: (a) => {
            const e = newMetaElement(enumOf(a[0] ?? 'BALL', META_TYPES, 'MetaBallElements.new(): error with keyword argument "type" - '));
            o.elements.push(e);
            return ref(e);
          },
          remove: (a, raw) => {
            if (refOf(raw[0])?.t !== 'MetaElement') throw new BpyError('TypeError', `MetaBallElements.remove(): error with argument 1, "element" -  Function.element expected a MetaElement type, not ${pyType(a[0])}`);
            const i = o.elements.findIndex((e) => e === a[0]);
            if (i < 0) throw new BpyError('RuntimeError', `Error: Metaball '${o.name}' does not contain spline given`);
            o.elements.splice(i, 1);
          },
          clear: () => {
            o.elements = [];
          }
        });
      }
    }
  }),
  MetaElement: {
    props: {
      ...shared<MetaElement>({
        type: choice('type', META_TYPES),
        co: vector('co'),
        rotation: {
          get: (o, p) => p.bound('Quaternion', o.rotation),
          set: (o, v) => (o.rotation = normalizeQuat(vec4(v, ASSIGN)))
        },
        radius: float('radius', 0),
        size_x: float('sizeX', 0, 20),
        size_y: float('sizeY', 0, 20),
        size_z: float('sizeZ', 0, 20),
        stiffness: float('stiffness', 0, 10),
        use_negative: flag('useNegative'),
        hide: flag('hide')
      }, (o, p) => p.s.blend.metaballs.find((d) => d.elements.includes(o))),
      use_scale_stiffness: flag('useScaleStiffness'),
      select: flag('select')
    }
  } satisfies Struct<MetaElement>
};
