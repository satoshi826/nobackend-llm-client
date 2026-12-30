// The scene and what lights and frames it, collections, and bpy.data itself
import type { Session } from '../api';
import { readFont } from '../font';
import { readImage } from '../image-file';
import { SELECT_MODES } from '../bmesh';
import { f32 } from '../math';
import { RENDER_RNA } from '../render-settings';
import { retype, textureType } from '../texture';
import { titled } from '../rna';
import { Blend, BpyError, Camera, Collection, ID, ID_TYPES, isIdKind, isObjectData, LIGHT_SHAPES, Obj, unsupported, World, type IdKind, type Light, type LightType, type Scene, type VectorFont, type ViewLayer } from '../scene';
import { changeMode } from '../select';
import { argument, ASSIGN, bool, enumOf, fromBase64, int, num, pointer, pyType, refOf, sequence, str, vec3 } from '../values';
import { animated } from './animation';
import { settingProp } from './setting';
import { fillMesh, meshName } from './object';
import { choice, color, datablock, fixed, flag, float, ids, integer, objects, ofKind, vector, movable, type List, type Place, type Prop, type Props, type Struct } from './struct';

/** What bpy.data.<kind>.new gives */
const newData = (b: Blend, kind: IdKind, a: unknown[]): ID => {
  const name = str(a[0], 'name');
  switch (kind) {
    case 'objects': {
      const d = a[1] ?? null;
      if (d === null || isObjectData(d)) return b.newObject(name, d);
      throw d instanceof ID ? unsupported(`An object with data of type ${ID_TYPES[d.kind]}`, 'Use a mesh, curve, metaball, lattice, armature, camera or light, or None for an empty.') : new BpyError('TypeError', `BlendDataObjects.new(): error with argument 2, "object_data" -  Function.object_data expected a ID type, not ${pyType(d)}`);
    }
    case 'meshes':
      return b.newMesh(name);
    case 'armatures':
      return b.newArmature(name);
    case 'curves': {
      const type = enumOf(a[1], ['CURVE', 'SURFACE', 'FONT'], 'type');
      if (type === 'SURFACE') throw unsupported("bpy.data.curves.new(type='SURFACE')", "Use type='CURVE', or build the surface as a mesh.");
      return b.newCurve(name, type);
    }
    case 'fonts':
      throw new BpyError('AttributeError', 'bpy_prop_collection: attribute "new" not found');
    case 'metaballs':
      return b.newMetaBall(name);
    case 'lattices':
      return b.newLattice(name);
    case 'images': {
      for (const [i, k] of ['width', 'height'].entries()) if (a[i + 1] === undefined || a[i + 1] === null) throw new BpyError('TypeError', `BlendDataImages.new(): required parameter "${k}" not specified`);
      const [alpha, float, stereo, isData, tiled] = a.slice(3).map((x) => x === true || x === 1);
      if (stereo || tiled) throw unsupported(`bpy.data.images.new(${stereo ? 'stereo3d' : 'tiled'}=True)`, 'Leave it out.');
      const image = b.newImage(name);
      image.width = Math.max(1, int(a[1], 'width'));
      image.height = Math.max(1, int(a[2], 'height'));
      image.alpha = !!alpha;
      image.float = !!float;
      image.colorspace = isData ? 'Non-Color' : float ? 'Linear Rec.709' : 'sRGB';
      image.reload();
      return image;
    }
    case 'actions':
      return b.newAction(name);
    case 'materials':
      return b.newMaterial(name);
    case 'cameras':
      return b.newCamera(name);
    case 'lights':
      return b.newLight(name, enumOf<LightType>(a[1], ['POINT', 'SUN', 'SPOT', 'AREA'], 'type'));
    case 'worlds':
      return b.newWorld(name);
    case 'textures': {
      if (a[1] === undefined) throw new BpyError('TypeError', 'BlendDataTextures.new(): required parameter "type" not specified');
      const type = textureType(a[1], 'type');
      return retype(b.newTexture(name), type);
    }
    case 'node_groups': {
      const type = enumOf(a[1], ['ShaderNodeTree', 'GeometryNodeTree', 'CompositorNodeTree', 'TextureNodeTree'], 'type');
      if (type !== 'ShaderNodeTree' && type !== 'GeometryNodeTree') throw unsupported(`bpy.data.node_groups.new(type='${type}')`, 'glTF holds nothing of it.');
      return Object.assign(b.newNodeGroup(name), { idname: type });
    }
    case 'collections':
      return b.newCollection(name);
    case 'scenes':
      throw unsupported('bpy.data.scenes.new()', 'Work in the one scene, bpy.context.scene.');
  }
};
/** A collection of bpy.data */
const blendData = (p: Place, kind: IdKind): List => {
  const type = `BlendData${kind.charAt(0).toUpperCase()}${kind.slice(1)}`;
  return ids(p, p.s.blend.list(kind), {
    new: (a) => p.s.id(newData(p.s.blend, kind, a)),
    ...(kind === 'meshes' && {
      new_from_object: (a: unknown[]) => {
        const obj = argument(a[0], Obj, 'Object', `${type}.new_from_object()`, 'object');
        const me = fillMesh(p.s.blend, obj, p.s.blend.newMesh(meshName(obj)));
        me.data.shapes = [];
        return p.s.id(me);
      }
    }),
    ...(kind === 'images' && {
      // Python reads the file: the core has no access to it
      load: (a: unknown[]) => {
        const [path, bytes] = [str(a[0], 'filepath'), str(a[1], 'bytes')];
        const have = a[2] === true ? p.s.blend.images.find((i) => i.path === path) : undefined;
        if (have) return p.s.id(have);
        const read = readImage(fromBase64(bytes));
        if (!read) throw unsupported(`Reading ${path}, which is no picture this bpy reads,`, "Convert it with Pillow first: from PIL import Image; Image.open(path).save('picture.png').");
        return p.s.id(Object.assign(p.s.blend.newImage(path.replace(/^.*\//, '')), read, { path }));
      }
    }),
    ...(kind === 'fonts' && {
      load: (a: unknown[]) => {
        const [path, bytes] = [str(a[0], 'filepath'), fromBase64(str(a[1], 'bytes'))];
        const given = (f: VectorFont) => {
          p.s.blend.loadedFonts.push(f);
          return p.s.id(f);
        };
        const have = a[2] === true ? p.s.blend.fonts.find((f) => f.path === path) : undefined;
        if (have) return given(have);
        const face = readFont(bytes);
        if (!face) throw String.fromCharCode(...bytes.subarray(0, 4)) === 'wOF2' ? unsupported(`Reading ${path}, a WOFF2 font,`, 'Load the .ttf or .otf file of the same font.') : new BpyError('RuntimeError', `Error: Cannot read '${path}': unsupported font format`);
        return given(Object.assign(p.s.blend.newFont(face.name || path.replace(/^.*\//, '')), { path, bytes }));
      }
    }),
    remove: (a) => {
      const id = argument(a[0], ID, ID_TYPES[kind], `${type}.remove()`, ID_TYPES[kind].toLowerCase());
      p.s.blend.remove(id);
    }
  });
};

const lightClass = (o: Light): string => `${titled(o.type)}Light`;
const ofLight = ofKind(lightClass);

/** The settings of Cycles or of baking: what a script did not change is Blender's default */
const renderSettings = (kept: 'cycles' | 'bake', type: 'CyclesRenderSettings' | 'BakeSettings'): Props<Scene> =>
  Object.fromEntries(
    Object.entries(RENDER_RNA[type] ?? {}).map(([k, rna]): [string, Prop<Scene>] => {
      const setting = settingProp(k, rna, type);
      return [k, { get: (o) => (o[kept].has(k) ? o[kept].get(k) : rna.d), set: (o, v, p) => setting.set?.({ settings: o[kept] }, v, p) }];
    })
  );

export const sceneStructs = {
  BlendData: { lists: { shape_keys: (_o: unknown, p: Place) => objects(p.s.blend.meshes.filter((m) => m.data.shapes.length).sort((a, b) => (a.keyName < b.keyName ? -1 : 1)), (m) => p.s.ref(m, 'Key'), (m) => m.keyName, {}), ...Object.fromEntries(Object.keys(ID_TYPES).filter(isIdKind).map((kind) => [kind, (_o: unknown, p: Place) => blendData(p, kind)])) } },

  Camera: movable<Camera>((b, name) => b.newCamera(name), {
    props: {
      type: {
        get: (o) => o.type,
        set: (o, v) => {
          const type = enumOf(v, ['PERSP', 'ORTHO', 'PANO', 'CUSTOM'], ASSIGN);
          if (type === 'PANO' || type === 'CUSTOM') throw unsupported(`camera.type = '${type}'`, "glTF has no such camera: use 'PERSP' or 'ORTHO'.");
          o.type = type;
        }
      },
      lens: float('lens', 1),
      sensor_width: float('sensorWidth', 1),
      sensor_height: float('sensorHeight', 1),
      sensor_fit: choice('sensorFit', ['AUTO', 'HORIZONTAL', 'VERTICAL']),
      clip_start: float('clipStart', 1e-6),
      clip_end: float('clipEnd', 1e-6),
      ortho_scale: float('orthoScale', 0),
      shift_x: float('shiftX'),
      shift_y: float('shiftY'),
      lens_unit: choice('lensUnit', ['MILLIMETERS', 'FOV']),
      angle: {
        get: (o) => f32(o.angle),
        set: (o, v, p) => (o.lens = f32(o.sensorWidth / 2 / Math.tan(num(v, p.what) / 2)))
      },
      dof: { get: (o, p) => p.s.ref(o, 'CameraDOFSettings') }
    }
  }),
  CameraDOFSettings: {
    props: {
      use_dof: flag('useDof'),
      focus_object: { get: (o, p) => p.s.id(o.focusObject), set: (o, v, p) => (o.focusObject = pointer(v, Obj, 'Object', p.what)) },
      focus_distance: float('focusDistance', 0),
      aperture_fstop: float('fStop', 0)
    }
  } satisfies Struct<Camera>,

  Light: movable<Light>((b, name, o) => b.newLight(name, o.type), {
    type: lightClass,
    props: {
      type: choice('type', ['POINT', 'SUN', 'SPOT', 'AREA']),
      energy: float('energy'),
      color: color('color', 3),
      shadow_soft_size: ofLight(float('shadowSoftSize', 0)),
      spot_size: ofLight(float('spotSize', Math.PI / 180, Math.PI)),
      spot_blend: ofLight(float('spotBlend', 0, 1)),
      angle: ofLight(float('angle', 0, Math.PI)),
      shape: ofLight(choice('shape', LIGHT_SHAPES)),
      size: ofLight(float('size', 0)),
      size_y: ofLight(float('sizeY', 0)),
      spread: ofLight(float('spread', 0, Math.PI)),
      use_custom_distance: flag('useCustomDistance'),
      cutoff_distance: float('cutoffDistance', 0),
      exposure: float('exposure'),
      normalize: flag('normalize'),
      use_shadow: fixed(true, bool)
    }
  }),

  World: movable<World>((b, name) => b.newWorld(name), {
    props: { color: color('color', 3), use_nodes: fixed(true, bool), node_tree: { get: (o, p) => p.s.ref(o, 'NodeTree') } }
  }),

  Collection: datablock<Collection>((b, name) => b.newCollection(name), {
    props: { hide_viewport: { get: (o) => o.hideViewport, set: (o, v, p) => {
          o.hideViewport = bool(v, p.what, p.float);
          p.s.blend.dropHidden();
        } }, hide_render: flag('hideRender'), instance_offset: vector('instanceOffset'), all_objects: { get: (o, p) => o.allObjects().map((x) => p.s.id(x)) } },
    lists: {
      objects: (o, p) => ids(p, o.objects, { link: (a) => p.s.blend.link(o, argument(a[0], Obj, 'Object', 'CollectionObjects.link()', 'object')), unlink: (a) => p.s.blend.unlink(o, argument(a[0], Obj, 'Object', 'CollectionObjects.unlink()', 'object')) }),
      children: (o, p) =>
        ids(p, o.children, {
          link: (a) => {
            const c = argument(a[0], Collection, 'Collection', 'CollectionChildren.link()', 'child');
            if (o.children.includes(c)) throw new BpyError('RuntimeError', `Collection '${c.name}' already in collection '${o.name}'`);
            o.children.push(c);
          },
          unlink: (a) => {
            o.children = o.children.filter((c) => c !== a[0]);
          }
        })
    }
  }),

  Scene: movable<Scene>((b, name) => b.newScene(name), {
    props: {
      collection: { get: (o, p) => p.s.id(o.collection) },
      camera: {
        get: (o, p) => p.s.id(o.camera),
        set: (o, v, p) => (o.camera = pointer(v, Obj, 'Object', p.what))
      },
      world: {
        get: (o, p) => p.s.id(o.world),
        set: (o, v, p) => (o.world = pointer(v, World, 'World', p.what))
      },
      render: { get: (o, p) => p.s.ref(o, 'RenderSettings') },
      cycles: { get: (o, p) => p.s.ref(o, 'CyclesRenderSettings') },
      cursor: { get: (o, p) => p.s.ref(o, 'View3DCursor') },
      unit_settings: { get: (o, p) => p.s.ref(o, 'UnitSettings') },
      tool_settings: { get: (o, p) => p.s.ref(o, 'ToolSettings') },
      frame_current: animated({
        get: (o) => o.frameCurrent,
        set: (o, v, p) => {
          o.frameCurrent = int(v, p.what, p.float);
          o.subframe = 0;
        }
      }),
      frame_subframe: { get: (o) => o.subframe },
      frame_current_final: { get: (o) => o.frameCurrent + o.subframe },
      frame_float: { get: (o) => o.frameCurrent + o.subframe },
      frame_step: integer('frameStep', 0),
      frame_start: integer('frameStart'),
      frame_end: integer('frameEnd')
    },
    methods: {
      frame_set: (o, a, kw, p) => {
        const frame = a[0] ?? kw.frame;
        if (frame === undefined) throw new BpyError('TypeError', 'Scene.frame_set(): required parameter "frame" not specified');
        if (typeof frame !== 'number' || !Number.isInteger(frame)) throw new BpyError('TypeError', `Scene.frame_set(): error with argument 1, "frame" -  Function.frame expected an int type, not ${typeof frame === 'number' ? 'float' : pyType(frame)}`);
        o.frameCurrent = frame;
        o.subframe = num(a[1] ?? kw.subframe ?? 0, 'subframe');
        p.s.blend.stale = true;
        p.s.update();
      },
      copy: () => {
        throw unsupported('Scene.copy()', 'Work in the one scene, bpy.context.scene.');
      }
    },
    lists: { objects: (_o, p) => ids(p, p.s.blend.sceneObjects()) }
  }),

  RenderSettings: {
    props: {
      resolution_x: integer('resolutionX', 4),
      resolution_y: integer('resolutionY', 4),
      resolution_percentage: integer('resolutionPercentage'),
      pixel_aspect_x: float('pixelAspectX', 1),
      pixel_aspect_y: float('pixelAspectY', 1),
      bake: { get: (o, p) => p.s.ref(o, 'BakeSettings') },
      fps: integer('fps', 1, 32767),
      fps_base: float('fpsBase', 1e-5, 1e6),
      engine: choice('engine', ['BLENDER_EEVEE', 'BLENDER_WORKBENCH', 'CYCLES'])
    }
  } satisfies Struct<Scene>,

  // What a bake reads of them: how many samples a pixel has. The rest says how Blender's own rendering goes
  CyclesRenderSettings: { props: renderSettings('cycles', 'CyclesRenderSettings') } satisfies Struct<Scene>,
  BakeSettings: {
    props: {
      ...renderSettings('bake', 'BakeSettings'),
      cage_object: { get: (o, p) => p.s.id(o.bakeCage), set: (o, v, p) => (o.bakeCage = pointer(v, Obj, 'Object', p.what)) }
    }
  } satisfies Struct<Scene>,

  // Kept for scripts that set them; Blender's glTF export does not read them
  ToolSettings: {
    props: {
      transform_pivot_point: choice('pivotPoint', ['BOUNDING_BOX_CENTER', 'CURSOR', 'INDIVIDUAL_ORIGINS', 'MEDIAN_POINT', 'ACTIVE_ELEMENT']),
      vertex_group_weight: float('vertexGroupWeight', 0, 1),
      mesh_select_mode: {
        get: (_o, p) => p.bound('Array', SELECT_MODES.map((m) => p.s.blend.selectMode.includes(m))),
        set: (_o, v, p) => {
          const on = sequence(v, 3, ASSIGN);
          const wrong = on.find((x) => typeof x !== 'boolean');
          if (wrong !== undefined) throw new BpyError('TypeError', `${ASSIGN} expected sequence items of type boolean, not ${pyType(wrong)}`);
          // One is always on
          if (!on.includes(true)) return;
          p.s.blend.selectMode = SELECT_MODES.filter((_, i) => on[i]);
          for (const { edit } of p.s.blend.meshes) if (edit) changeMode(edit, p.s.blend.selectMode);
        }
      }
    }
  } satisfies Struct<Scene>,

  UnitSettings: {
    props: {
      system: choice('unitSystem', ['NONE', 'METRIC', 'IMPERIAL']),
      system_rotation: choice('unitRotation', ['DEGREES', 'RADIANS']),
      scale_length: float('unitScale', 1e-5, 1e5),
      length_unit: choice('lengthUnit', ['ADAPTIVE', 'KILOMETERS', 'METERS', 'CENTIMETERS', 'MILLIMETERS', 'MICROMETERS', 'MILES', 'FEET', 'INCHES', 'THOU']),
      mass_unit: choice('massUnit', ['ADAPTIVE', 'TONNES', 'KILOGRAMS', 'GRAMS', 'MILLIGRAMS', 'POUNDS', 'OUNCES']),
      use_separate: flag('unitSeparate')
    }
  } satisfies Struct<Scene>,

  View3DCursor: {
    props: {
      location: {
        get: (_o, p) => p.bound('Vector', p.s.blend.cursor),
        set: (_o, v, p) => (p.s.blend.cursor = vec3(v, ASSIGN))
      }
    }
  } satisfies Struct<Scene>,

  ViewLayer: {
    props: {
      name: { get: (o) => o.name },
      layer_collection: { get: (_o, p) => p.s.ref(p.s.blend.scene.collection, 'LayerCollection') },
      active_layer_collection: {
        get: (_o, p) => p.s.ref(p.s.blend.activeCollection, 'LayerCollection'),
        set: (_o, v, p) => {
          if (!(v instanceof Collection) || refOf(p.raw)?.t !== 'LayerCollection') throw new BpyError('TypeError', `${p.what} expected a LayerCollection type, not ${pyType(v)}`);
          p.s.blend.activeCollection = v;
        }
      },
      depsgraph: { get: (_o, p) => p.s.ref(p.s.depsgraph, 'Depsgraph') }
    },
    methods: { update: (_o, _a, _kw, p) => p.s.update() },
    lists: { objects: (_o, p) => ids(p, p.s.blend.layerObjects()) }
  } satisfies Struct<ViewLayer>,
  // A collection as the view layer has it
  LayerCollection: {
    props: {
      name: { get: (o) => o.name },
      collection: { get: (o, p) => p.s.id(o) },
      exclude: {
        get: (o, p) => p.s.blend.viewLayer.excluded.has(o),
        set: (o, v, p) => {
          const { blend } = p.s;
          // The scene's own cannot be left out
          if (o === blend.scene.collection) return;
          const { excluded } = blend.viewLayer;
          const on = bool(v, p.what, p.float);
          for (const c of o.withAll()) if (on) excluded.add(c);
            else excluded.delete(c);
          blend.dropHidden();
        }
      },
      hide_viewport: {
        get: (o, p) => p.s.blend.viewLayer.hidden.has(o),
        set: (o, v, p) => {
          if (bool(v, p.what, p.float)) p.s.blend.viewLayer.hidden.add(o);
          else p.s.blend.viewLayer.hidden.delete(o);
          p.s.blend.dropHidden();
        }
      }
    },
    lists: { children: (o, p) => objects(o.children, (c) => p.s.ref(c, 'LayerCollection'), (c) => c.name, undefined) }
  } satisfies Struct<Collection>,

  Depsgraph: {
    props: { scene: { get: (_o, p) => p.s.id(p.s.blend.scene) }, view_layer: { get: (_o, p) => p.s.ref(p.s.blend.viewLayer, 'ViewLayer') } },
    methods: { update: (_o, _a, _kw, p) => p.s.update() }
  } satisfies Struct<Session['depsgraph']>
};
