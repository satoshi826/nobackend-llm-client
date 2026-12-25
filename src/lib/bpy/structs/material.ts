// Materials: their nodes, sockets and color ramps, with the images and textures
import { channelsOf, encodePicture, jpegQuality, pixelsOf, readImage } from '../image-file';
import { at, f32 } from '../math';
import { missing, titled } from '../rna';
import { BpyError, COLORSPACES, copyInto, ID, Image, linkedInput, Material, NODE_TYPES, NodeGroup, numbered, ShaderNode, unsupported, type Curve, type Mesh, type NodeLink, type RampStop, type SocketType, type SocketValue, type Texture, type World } from '../scene';
import { textureAt } from '../texture';
import { argument, ASSIGN, bool, decimal, enumOf, floats, fromBase64, int, mathValue, num, pointer, pyType, refOf, str, toBase64, vec3, type Ref } from '../values';
import { always, choice, color, datablock, fixed, flag, float, ids, integer, itemOf, nothing, objects, ofKind, onlyAs, places, text, type List, type Place, type Prop, type Props, type Struct } from './struct';

const TEXTURES = ['NONE', 'BLEND', 'CLOUDS', 'DISTORTED_NOISE', 'IMAGE', 'MAGIC', 'MARBLE', 'MUSGRAVE', 'NOISE', 'STUCCI', 'VORONOI', 'WOOD'];
export const textureType = (v: unknown, what: string): Texture['type'] => {
  const type = enumOf(v, TEXTURES, what);
  if (type === 'CLOUDS' || type === 'VORONOI') return type;
  throw unsupported(`A ${type} texture`, "Use 'CLOUDS' or 'VORONOI', or move the vertices yourself with mathutils.noise.");
};
const weight = (i: number): Prop<Texture> => ({ get: (o) => o.weights[i], set: (o, v, p) => (o.weights[i] = f32(Math.min(2, Math.max(-2, num(v, p.what))))) });
const textureClass = (o: Texture): string => `${titled(o.type)}Texture`;
const ofTexture = ofKind(textureClass);
/** The materials of a mesh or curve */
export const materials = (p: Place, o: Mesh | Curve, ops: List['ops'] = {}): List =>
  ids(p, o.materials, {
    append: (a) => void o.materials.push(a[0] === null ? null : argument(a[0], Material, 'Material', 'IDMaterials.append()', 'material')),
    clear: () => {
      o.materials = [];
    },
    ...ops
  });
const socketRef = (p: Place, v: unknown): { node: ShaderNode; i: number; output: boolean } => {
  const r = refOf(v);
  const node = r?.t === 'NodeSocket' ? p.s.arg(v) : undefined;
  if (!r || !(node instanceof ShaderNode)) throw new BpyError('TypeError', 'NodeLinks.new(): error with argument 1, "input" - Function.input expected a NodeSocket type');
  return { node, i: r.i ?? 0, output: r.j === 1 };
};
const socket = (o: ShaderNode, { i = 0, j }: Pick<Ref, 'i' | 'j'>): SocketType | undefined => (j === 1 ? o.kind.outputs : o.kind.inputs)[i];
/** Nodes whose sockets are not found by their identifiers */
const BY_NAME = new Set(['ShaderNodeMix', 'ShaderNodeMapRange']);
const sockets = (p: Place, o: ShaderNode, list: SocketType[], j: number): List => ({ size: list.length, item: (i) => p.s.ref(o, 'NodeSocket', i, j), key: (i) => list[i]?.n ?? '', alias: (i) => (BY_NAME.has(o.idname) ? undefined : list[i]?.id), on: (i) => !!list[i] && o.isOn(list[i]) });
/** The material or world whose tree a node is in */
const treeOf = (p: Place, n: ShaderNode): Material | World | undefined => [...p.s.blend.materials, ...p.s.blend.worlds].find((m) => m.nodes.includes(n));
const isLinked = (p: Place, n: ShaderNode, id: string, output: boolean): boolean => {
  const t = treeOf(p, n);
  return !!t && (output ? t.links.some((l) => l.from === n && l.fromSocket === id) : linkedInput(t, n, id));
};

/** The class of a socket, but for the variants a unit or a range gives a number's */
const SOCKETS: Record<string, string | undefined> = { RGBA: 'Color', VALUE: 'Float', INT: 'Int', BOOLEAN: 'Bool', VECTOR: 'Vector', STRING: 'String', SHADER: 'Shader' };
const socketType = (k: SocketType | undefined): string => `NodeSocket${SOCKETS[k?.t ?? ''] ?? ''}`;

/** A value given to a socket, as the one it had is */
const socketValue = (k: SocketType, old: SocketValue, v: unknown, p: Place): SocketValue =>
  Array.isArray(old) ? floats(v, old.length, ASSIGN).map((x) => (k.t === 'RGBA' ? Math.max(0, x) : x)) : typeof old === 'boolean' ? bool(v, p.what, p.float) : typeof old === 'string' ? str(v, p.what) : k.t === 'INT' ? int(v, p.what, p.float) : f32(num(v, p.what));

/** A number kept between the least and the most a setting takes */
const within = ({ min = -Infinity, max = Infinity }: { min?: number; max?: number }, v: number): number => Math.min(max, Math.max(min, v));

/** The settings of every node type (shader-nodes.json): each node answers those of its own type */
const nodeSettings: Props<ShaderNode> = Object.fromEntries(
  [...new Set(Object.values(NODE_TYPES).flatMap((k) => Object.keys(k?.props ?? {})))].map((k): [string, Prop<ShaderNode>] => [
    k,
    {
      get: (o, p) => {
        if (!o.props.has(k)) throw missing(o.idname, k);
        const v = o.props.get(k);
        return v instanceof ID ? p.s.id(v) : typeof v === 'number' ? (o.kind.props[k]?.t === 'int' ? v : decimal(v)) : typeof v === 'string' || typeof v === 'boolean' ? v : null;
      },
      set: (o, v, { what }) => {
        const p = o.kind.props[k];
        if (!p) throw missing(o.idname, k);
        o.props.set(k, p.t === 'enum' ? enumOf(v, p.items ?? [], ASSIGN) : p.t === 'string' ? str(v, what) : p.t === 'image' ? pointer(v, Image, 'Image', what) : p.t === 'boolean' ? bool(v, what) : p.t === 'int' ? within(p, int(v, what)) : within(p, f32(num(v, what))));
      }
    }
  ])
);

/** Blender keeps a color ramp's stops in order of position */
const sortStops = (stops: RampStop[]) => stops.sort((a, b) => a.position - b.position);

/** The color a ramp gives at a position, as a new stop there takes it */
function rampColor(stops: RampStop[], p: number): number[] {
  const after = stops.findIndex((x) => x.position >= p);
  const b = stops[after];
  const a = stops[after - 1];
  if (!b) return [...(stops.at(-1)?.color ?? [0, 0, 0, 1])];
  if (!a || b.position === a.position) return [...b.color];
  const t = (p - a.position) / (b.position - a.position);
  return a.color.map((c, k) => f32(c + ((b.color[k] ?? 0) - c) * t));
}

/** The inputs a node group can have, by the class of their socket */
const GROUP_SOCKETS: Record<string, Omit<SocketType, 'n' | 'id'> | undefined> = {
  NodeSocketFloat: { t: 'VALUE', d: 0 },
  NodeSocketInt: { t: 'INT', d: 0 },
  NodeSocketBool: { t: 'BOOLEAN', d: false },
  NodeSocketVector: { t: 'VECTOR', d: [0, 0, 0] },
  NodeSocketColor: { t: 'RGBA', d: [0, 0, 0, 1] },
  NodeSocketString: { t: 'STRING', d: '' },
  NodeSocketShader: { t: 'SHADER' }
};
const IN_GROUP = "Put the nodes in the material itself. A node group here has inputs only, for the exporter's 'glTF Material Output'.";
const inGroup = (what: string) => (): List => ({
  size: 0,
  item: () => null,
  ops: {
    new: () => {
      throw unsupported(`Making ${what} in a node group`, IN_GROUP);
    },
    clear: nothing
  }
});

export const materialStructs = {
  Material: datablock<Material>((b, name) => b.newMaterial(name), {
    props: {
      use_nodes: fixed(true, bool),
      node_tree: { get: (o, p) => p.s.ref(o, 'NodeTree') },
      diffuse_color: color('diffuseColor', 4),
      metallic: float('metallic', 0, 1),
      roughness: float('roughness', 0, 1),
      use_backface_culling: flag('useBackfaceCulling'),
      // Kept by Blender for old scripts: another way to say surface_render_method
      blend_method: {
        get: (o) => (o.surfaceRenderMethod === 'BLENDED' ? 'BLEND' : 'HASHED'),
        set: (o, v) => (o.surfaceRenderMethod = enumOf(v, ['OPAQUE', 'CLIP', 'HASHED', 'BLEND'], ASSIGN) === 'BLEND' ? 'BLENDED' : 'DITHERED')
      },
      surface_render_method: choice('surfaceRenderMethod', ['DITHERED', 'BLENDED'])
    }
  }),

  NodeTree: {
    type: () => 'ShaderNodeTree',
    props: { name: { get: (o) => (o instanceof Material ? 'Shader Nodetree' : 'World Nodetree') }, type: always('SHADER') },
    lists: {
      nodes: (o, p) => {
        const ref = (n: ShaderNode) => p.s.ref(n, 'ShaderNode');
        return objects(o.nodes, ref, (n) => n.name, {
          new: (a) => {
            const type = str(a[0], 'type');
            const kind = NODE_TYPES[type];
            if (!kind) throw new BpyError('RuntimeError', `Error: Node type ${type} undefined`);
            const n = new ShaderNode(numbered(kind.name, (x) => o.nodes.some((y) => y.name === x)), type);
            o.nodes.push(n);
            return ref(n);
          },
          active: () => (o.activeNode && o.nodes.includes(o.activeNode) ? ref(o.activeNode) : null),
          set: (a) => {
            const node = a[1];
            if (node !== null && !(node instanceof ShaderNode)) throw new BpyError('TypeError', `${ASSIGN} Nodes.active expected a Node type, not ${pyType(node)}`);
            if (node && !o.nodes.includes(node)) throw new BpyError('RuntimeError', `Error: Node '${node.name}' not found in node tree`);
            o.activeNode = node;
            if (node) node.select = true;
            if (node?.isTexture) o.activeTexture = node;
          },
          remove: (a) => {
            const n = a[0];
            if (!o.nodes.some((x) => x === n)) throw new BpyError('RuntimeError', 'Error: Unable to locate node in node tree');
            o.nodes = o.nodes.filter((x) => x !== n);
            o.links = o.links.filter((l) => l.from !== n && l.to !== n);
          },
          clear: () => {
            o.nodes = [];
            o.links = [];
          }
        });
      },
      links: (o, p) => {
        const ref = (l: NodeLink) => p.s.ref(l, 'NodeLink');
        return objects(o.links, ref, undefined, {
          new: (_a, raw) => {
            const [a, b] = [socketRef(p, raw[0]), socketRef(p, raw[1])];
            // Either order works, as in Blender: the output feeds the input
            const [from, to] = a.output ? [a, b] : [b, a];
            if (!from.output || to.output || !o.nodes.includes(from.node) || !o.nodes.includes(to.node)) throw new BpyError('RuntimeError', 'Error: Same input/output direction of sockets');
            const link: NodeLink = { from: from.node, fromSocket: from.node.kind.outputs[from.i]?.id ?? '', to: to.node, toSocket: to.node.kind.inputs[to.i]?.id ?? '' };
            // An input takes one link: a new one replaces it
            o.links = [...o.links.filter((l) => !(l.to === link.to && l.toSocket === link.toSocket)), link];
            return ref(link);
          },
          remove: (a) => {
            o.links = o.links.filter((x) => x !== a[0]);
          },
          clear: () => {
            o.links = [];
          }
        });
      }
    }
  } satisfies Struct<Material | World>,

  NodeGroup: datablock<NodeGroup>((b, name) => b.newNodeGroup(name), {
    type: () => 'ShaderNodeTree',
    props: {
      type: always('SHADER'),
      bl_idname: always('ShaderNodeTree'),
      interface: { get: (o, p) => p.s.ref(o, 'NodeTreeInterface') }
    },
    lists: { nodes: inGroup('nodes'), links: inGroup('links') }
  }),

  NodeTreeInterface: {
    methods: {
      new_socket: (o, a, kw, p) => {
        const asked = a[0] ?? kw.name;
        if (asked === undefined) throw new BpyError('TypeError', 'NodeTreeInterface.new_socket(): required parameter "name" not specified');
        const type = enumOf(kw.socket_type ?? 'NodeSocketFloat', [...Object.keys(GROUP_SOCKETS), 'NodeSocketMenu', 'NodeSocketBundle', 'NodeSocketClosure'], 'socket_type');
        const made = GROUP_SOCKETS[type];
        if (enumOf(kw.in_out ?? 'INPUT', ['INPUT', 'OUTPUT'], 'in_out') === 'OUTPUT' || !made) throw unsupported(made ? 'An output of a node group' : `A group input of the type ${type}`, IN_GROUP);
        o.sockets = [...o.sockets, { n: str(asked, 'name'), id: `Socket_${o.next++}`, ...made }];
        // The Group nodes that show this group have the new input at its value
        for (const m of [...p.s.blend.materials, ...p.s.blend.worlds]) for (const n of m.nodes) if (n.props.get('node_tree') === o) n.fillInputs();
        return p.s.ref(o, 'NodeTreeInterfaceSocket', o.sockets.length - 1);
      },
      clear: (o) => {
        o.sockets = [];
      }
    },
    lists: { items_tree: (o, p) => places(p, o.sockets.length, o, 'NodeTreeInterfaceSocket', { key: (i) => o.sockets[i]?.n ?? '' }) }
  } satisfies Struct<NodeGroup>,

  NodeTreeInterfaceSocket: {
    type: (o, { i = 0 }) => `NodeTreeInterfaceSocket${SOCKETS[o.sockets[i]?.t ?? ''] ?? ''}`,
    props: {
      name: { get: (o, p) => o.sockets[p.i]?.n ?? '', set: (o, v, p) => (o.sockets = o.sockets.map((s, i) => (i === p.i ? { ...s, n: str(v, p.what) } : s))) },
      identifier: { get: (o, p) => o.sockets[p.i]?.id ?? '' },
      item_type: always('SOCKET'),
      in_out: always('INPUT'),
      socket_type: { get: (o, p) => socketType(o.sockets[p.i]) },
      default_value: {
        get: (o, p) => {
          const v = o.sockets[p.i]?.d;
          return Array.isArray(v) ? p.bound('Floats', v) : o.sockets[p.i]?.t === 'INT' ? v : typeof v === 'number' ? decimal(v) : v;
        },
        set: (o, v, p) => {
          const old = o.sockets[p.i];
          if (old?.d === undefined) throw missing('NodeTreeInterfaceSocketShader', p.name);
          o.sockets = o.sockets.map((s) => (s === old ? { ...s, d: socketValue(s, old.d ?? 0, v, p) } : s));
        }
      },
      // Limits of a slider in Blender's window: a script's own value may pass them
      min_value: fixed(-3.4028234663852886e38, num),
      max_value: fixed(3.4028234663852886e38, num),
      description: fixed('', str)
    }
  } satisfies Struct<NodeGroup>,

  ShaderNode: {
    type: (o) => o.idname,
    props: {
      name: { get: (o) => o.name, set: (o, v, p) => (o.name = numbered(str(v, p.what), (n) => treeOf(p, o)?.nodes.some((x) => x !== o && x.name === n) ?? false)) },
      label: text('label'),
      select: flag('select'),
      bl_idname: { get: (o) => o.idname },
      type: { get: (o) => o.kind.type },
      location: {
        get: (o, p) => p.bound('Vector', o.location),
        set: (o, v) => {
          const a = floats(v, 2, ASSIGN);
          o.location = [at(a, 0), at(a, 1)];
        }
      },
      color_ramp: {
        get: (o, p) => {
          if (!o.ramp) throw missing(o.idname, 'color_ramp');
          return p.s.ref(o, 'ColorRamp');
        }
      },
      node_tree: {
        get: (o, p) => {
          const group = o.props.get('node_tree');
          if (group === undefined) throw missing(o.idname, 'node_tree');
          return p.s.id(group instanceof NodeGroup ? group : null);
        },
        set: (o, v, p) => {
          if (!o.props.has('node_tree')) throw missing(o.idname, 'node_tree');
          o.props.set('node_tree', pointer(v, NodeGroup, 'NodeTree', p.what));
          o.fillInputs();
        }
      },
      ...nodeSettings
    },
    lists: { inputs: (o, p) => sockets(p, o, o.kind.inputs, 0), outputs: (o, p) => sockets(p, o, o.kind.outputs, 1) }
  } satisfies Struct<ShaderNode>,

  NodeSocket: {
    type: (o, p) => socketType(socket(o, p)),
    props: {
      name: { get: (o, p) => socket(o, p)?.n ?? '' },
      identifier: { get: (o, p) => socket(o, p)?.id ?? '' },
      enabled: {
        get: (o, p) => {
          const k = socket(o, p);
          return k !== undefined && o.isOn(k);
        }
      },
      is_output: { get: (_o, p) => p.j === 1 },
      links: {
        get: (o, p) => {
          const id = socket(o, p)?.id;
          return (treeOf(p, o)?.links ?? []).filter((l) => (p.j === 1 ? l.from === o && l.fromSocket === id : l.to === o && l.toSocket === id)).map((l) => p.s.ref(l, 'NodeLink'));
        }
      },
      is_linked: { get: (o, p) => isLinked(p, o, socket(o, p)?.id ?? '', p.j === 1) },
      type: { get: (o, p) => socket(o, p)?.t ?? '' },
      node: { get: (o, p) => p.s.ref(o, 'ShaderNode') },
      default_value: {
        get: (o, p) => {
          const k = socket(o, p);
          if (k?.d === undefined) throw missing(socketType(k), p.name);
          const v = p.j === 1 ? o.outputValue(k.id) : o.inputs.get(k.id);
          if (v === undefined) throw missing(socketType(k), p.name);
          return Array.isArray(v) ? p.bound(v.length === 3 && k.t !== 'RGBA' ? 'Vector' : 'Floats', v) : k.t === 'INT' ? v : decimal(v);
        },
        set: (o, v, p) => {
          const k = socket(o, p);
          if (!k) return;
          const old = p.j === 1 ? o.outputValue(k.id) : o.inputs.get(k.id);
          if (old === undefined) throw missing(socketType(k), p.name);
          (p.j === 1 ? o.outputs : o.inputs).set(k.id, socketValue(k, old, v, p));
        }
      }
    }
  } satisfies Struct<ShaderNode>,

  NodeLink: {
    props: {
      from_node: { get: (o, p) => p.s.ref(o.from, 'ShaderNode') },
      to_node: { get: (o, p) => p.s.ref(o.to, 'ShaderNode') },
      from_socket: { get: (o, p) => p.s.ref(o.from, 'NodeSocket', o.from.kind.outputs.findIndex((x) => x.id === o.fromSocket), 1) },
      to_socket: { get: (o, p) => p.s.ref(o.to, 'NodeSocket', o.to.kind.inputs.findIndex((x) => x.id === o.toSocket), 0) },
      is_valid: always(true)
    }
  } satisfies Struct<NodeLink>,

  ColorRamp: {
    props: {
      interpolation: {
        get: (o) => o.ramp?.interpolation,
        set: (o, v) => {
          if (o.ramp) o.ramp.interpolation = enumOf(v, ['EASE', 'CARDINAL', 'LINEAR', 'B_SPLINE', 'CONSTANT'], ASSIGN);
        }
      },
      color_mode: {
        get: (o) => o.ramp?.colorMode,
        set: (o, v) => {
          if (o.ramp) o.ramp.colorMode = enumOf(v, ['RGB', 'HSV', 'HSL'], ASSIGN);
        }
      }
    },
    lists: {
      elements: (o, p) => {
        const stops = o.ramp?.stops;
        if (!stops) return undefined;
        return places(p, stops.length, o, 'ColorRampElement', {
          ops: {
            new: (a) => {
              if (stops.length >= 32) throw new BpyError('RuntimeError', 'Error: Unable to add element to colorband (limit 32)');
              const position = f32(num(a[0], 'position'));
              const stop = { position, color: rampColor(stops, position) };
              stops.push(stop);
              sortStops(stops);
              return p.s.ref(o, 'ColorRampElement', stops.indexOf(stop));
            },
            remove: (_a, raw) => {
              const i = itemOf(raw[0], 'ColorRampElement');
              if (stops.length <= 1) throw new BpyError('RuntimeError', 'Error: Unable to remove last element from colorband');
              if (i < 0 || i >= stops.length) throw new BpyError('ValueError', 'Element not found in element collection or last element');
              stops.splice(i, 1);
            }
          }
        });
      }
    }
  } satisfies Struct<ShaderNode>,

  ColorRampElement: {
    props: {
      position: {
        get: (o, p) => o.ramp?.stops[p.i]?.position ?? 0,
        set: (o, v, p) => {
          // They are put in order when the next one is made
          const stop = o.ramp?.stops[p.i];
          if (stop) stop.position = f32(Math.min(1, Math.max(0, num(v, p.what))));
        }
      },
      color: {
        get: (o, p) => p.bound('Floats', o.ramp?.stops[p.i]?.color ?? [0, 0, 0, 1]),
        set: (o, v, p) => {
          const stop = o.ramp?.stops[p.i];
          if (stop) stop.color = floats(v, 4, ASSIGN);
        }
      },
      alpha: {
        get: (o, p) => o.ramp?.stops[p.i]?.color[3] ?? 1,
        set: (o, v, p) => {
          const stop = o.ramp?.stops[p.i];
          if (stop) stop.color[3] = f32(num(v, p.what));
        }
      }
    }
  } satisfies Struct<ShaderNode>,

  Image: datablock<Image>((b, name) => b.newImage(name), {
    props: {
      size: { get: (o, p) => p.bound('Array', [o.width, o.height]) },
      channels: always(4),
      depth: { get: (o) => o.file?.depth ?? (o.alpha ? 32 : 24) * (o.float ? 4 : 1) },
      is_float: { get: (o) => o.float || (o.file?.depth ?? 0) > 32 },
      ...Object.fromEntries(['filepath', 'filepath_raw'].map((k): [string, Prop<Image>] => [k, {
        get: (o) => o.path,
        set: (o, v, p) => {
          if (o.file) throw unsupported(`image.${k} = '${str(v, ASSIGN)}' of an image that has a file`, 'Read another picture with bpy.data.images.load(path); save this one elsewhere with image.save(filepath=path).');
          o.path = str(v, ASSIGN);
          if (k === 'filepath_raw') return;
          if (o.dirty) p.s.messages.push(`Warning: image.filepath = ... emptied "${o.name}", as in Blender: what was baked or drawn in it is gone. Set image.filepath_raw before image.save().`);
          o.reload();
        }
      }])),
      has_data: always(true),
      is_dirty: { get: (o) => o.dirty },
      source: { get: (o) => (o.packed || o.file ? 'FILE' : 'GENERATED') },
      type: { get: (o) => (o.packed || o.file ? 'IMAGE' : 'UV_TEST') },
      file_format: {
        get: (o) => o.format ?? o.file?.format ?? 'PNG',
        set: (o, v) => {
          const f = str(v, ASSIGN);
          if (f !== 'PNG' && f !== 'JPEG') throw unsupported(`image.file_format = '${f}'`, "Use 'PNG' or 'JPEG'.");
          o.format = f;
        }
      },
      alpha_mode: {
        get: (o) => o.alphaMode,
        set: (o, v) => {
          if (v !== 'STRAIGHT' && v !== 'CHANNEL_PACKED') throw unsupported(`image.alpha_mode = ${JSON.stringify(v)}`, "Leave it 'STRAIGHT'.");
          o.alphaMode = v;
          if (o.packed || o.file) o.reload();
        }
      },
      colorspace_settings: { get: (o, p) => p.s.ref(o, 'ColorManagedInputColorspaceSettings') },
      packed_file: { get: (o, p) => (o.packed || o.held ? p.s.ref(o, 'PackedFile') : null) }
    },
    methods: {
      copy: (o, _a, _kw, p) => {
        const copy = copyInto(o, p.s.blend.newImage(o.name));
        copy.reload();
        return p.s.id(copy);
      },
      pack: (o) => {
        if (o.unchanged) {
          o.held = true;
          return;
        }
        delete o.file;
        o.held = false;
        o.packed = o.alpha ? o.pixels.slice() : o.pixels.map((x, i) => (i % 4 === 3 ? (o.float ? 1 : 255) : x));
        o.dirty = false;
      },
      update: nothing,
      // The pixels as bytes, whose floats Python has as an array
      pixels_get: (o) => toBase64(new Uint8Array((o.pixels instanceof Float32Array ? o.pixels.slice() : Float32Array.from(pixelsOf(o), (x) => x / 255)).buffer)),
      pixels_set: (o, a) => {
        const v = new Float32Array(fromBase64(str(a[0], 'pixels')).buffer);
        o.pixels = o.float ? v : Uint8Array.from(v, (x) => Math.round(f32(Math.min(1, Math.max(0, x)) * 255)));
        o.dirty = true;
      },
      save: (o, _a, { filepath, quality, save_copy }, { s }) => {
        const path = filepath === undefined ? o.path : str(filepath, 'filepath');
        if (!path) throw new BpyError('RuntimeError', `Error: Image '${o.name}' could not be saved to ''`);
        const format = o.format ?? o.file?.format ?? 'PNG';
        const { unchanged } = o;
        const bytes = unchanged?.format === format ? unchanged.bytes : encodePicture(o.width, o.height, channelsOf(o), format === 'JPEG' ? { quality: jpegQuality(quality === undefined ? 0 : int(quality, 'quality')) } : undefined).bytes;
        s.write([{ path: path.startsWith('//') ? s.mainfile.replace(/[^/]*$/, '') + path.slice(2) : path, bytes }]);
        if (save_copy === true) return;
        o.file = readImage(bytes)?.file;
        o.dirty = false;
      },
      ...Object.fromEntries(['save_render', 'reload', 'scale'].map((k) => [k, () => {
        throw unsupported(`Image.${k}()`, k === 'scale' ? 'Make the image at the size it needs.' : k === 'reload' ? 'Read the picture again with bpy.data.images.load(path).' : 'Use image.save(filepath=path).');
      }]))
    }
  }),

  ColorManagedInputColorspaceSettings: {
    props: {
      name: {
        get: (o) => o.colorspace,
        set: (o, v) => {
          const space = COLORSPACES.find((x) => x === v);
          if (!space) throw unsupported(`colorspace_settings.name = ${JSON.stringify(v)}`, "Use 'sRGB' for colors and 'Non-Color' for data.");
          o.colorspace = space;
          o.reload();
        }
      }
    }
  } satisfies Struct<Image>,

  PackedFile: { props: { size: { get: (o) => (o.held ? o.file?.bytes : o.packed)?.length ?? 0 } } } satisfies Struct<Image>,

  Texture: datablock<Texture>((b, name) => b.newTexture(name), {
    type: textureClass,
    props: {
      type: { get: (o) => o.type, set: (o, v) => (o.type = textureType(v, ASSIGN)) },
      noise_scale: float('noiseScale', 0.0001),
      intensity: float('intensity', 0, 2),
      contrast: float('contrast', 0, 5),
      use_clamp: onlyAs('Texture.use_clamp', false, 'Leave it off.'),
      use_color_ramp: onlyAs('Texture.use_color_ramp', false, 'Leave it off, and change strength and mid_level of the modifier.'),
      noise_depth: ofTexture(integer('noiseDepth', 0, 30)),
      noise_type: ofTexture(choice('noiseType', ['SOFT_NOISE', 'HARD_NOISE'])),
      noise_basis: ofTexture(onlyAs('CloudsTexture.noise_basis', 'BLENDER_ORIGINAL', 'Leave it as it is.')),
      cloud_type: ofTexture(onlyAs('CloudsTexture.cloud_type', 'GRAYSCALE', 'Leave it as it is.')),
      weight_1: ofTexture(weight(0)),
      weight_2: ofTexture(weight(1)),
      weight_3: ofTexture(weight(2)),
      weight_4: ofTexture(weight(3)),
      noise_intensity: ofTexture(float('noiseIntensity', 0.01, 10)),
      distance_metric: ofTexture(onlyAs('VoronoiTexture.distance_metric', 'DISTANCE', 'Leave it as it is.')),
      color_mode: ofTexture(onlyAs('VoronoiTexture.color_mode', 'INTENSITY', 'Leave it as it is.'))
    },
    methods: {
      evaluate: (o, a, kw) => {
        const v = f32(textureAt(o, vec3(a[0] ?? kw.value, 'Texture.evaluate()')));
        return mathValue('Vector', [0, 0, 0, v]);
      },
    }
  })
};
