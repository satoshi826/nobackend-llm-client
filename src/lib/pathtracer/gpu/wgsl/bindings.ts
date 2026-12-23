// What the kernels' variables are bound to, stated once. The shader's declarations (declared), the device's layouts
// (layoutEntries) and what a bind group holds (bound) are all made from these tables.
//
// A shader stage has 8 storage buffers on every device, and the eye's kernels use them all: the scene's three, the
// paths, the image, what they leave for each other, the photons, the cache of light.

// GPUShaderStage, by its value in the specification (as in buffers.ts)
const COMPUTE = 0x4;

/** How a variable is bound: a uniform block, a storage buffer the kernel reads or also writes, or the array texture */
type Bound = 'uniform' | 'read' | 'write' | 'texture';

/** A group of bindings: its number, and for each variable of the shader its number in the group, how it is bound and its type there */
interface Group {
  group: number;
  bindings: Record<string, { binding: number; as: Bound; type: string }>;
}

/** What every kernel is bound to: the uniform block, the scene, the paths and what the kernel writes for each pixel */
export const SCENE_GROUP = {
  group: 0,
  bindings: {
    params: { binding: 0, as: 'uniform', type: 'Params' },
    nodes: { binding: 1, as: 'read', type: 'array<Node>' },
    triangles: { binding: 2, as: 'read', type: 'array<vec4f>' },
    // The tables of prepare.ts and, after them, the triangles' attributes (from params.attributes on) in one buffer
    tables: { binding: 3, as: 'read', type: 'array<vec4f>' },
    state: { binding: 4, as: 'write', type: 'PathBuffer' },
    // r, g, b summed over the samples done, and their number
    accum: { binding: 5, as: 'write', type: 'array<vec4f>' },
    // One layer for each texture, 8 bits a channel, colour sRGB-encoded
    textures: { binding: 6, as: 'texture', type: 'texture_2d_array<f32>' }
  }
} as const satisfies Group;

/** The eye's kernels' own: what they leave for each other, the photons (photons.ts) and the cache of light's cells (cache.ts) */
export const EYE_GROUP = {
  group: 1,
  bindings: {
    work: { binding: 0, as: 'write', type: 'array<Work>' },
    photons: { binding: 2, as: 'read', type: 'array<u32>' },
    cells: { binding: 3, as: 'write', type: 'array<Cell>' }
  }
} as const satisfies Group;

/** The light's kernel's own: its sums, the paths of a round, and the photons' buffer as this kernel writes it */
export const LIGHT_GROUP = {
  group: 1,
  bindings: {
    splats: { binding: 0, as: 'write', type: 'array<atomic<u32>>' },
    aim: { binding: 1, as: 'uniform', type: 'Aim' },
    photonsOut: { binding: 2, as: 'write', type: 'array<atomic<u32>>' }
  }
} as const satisfies Group;

/** The surfaces' kernel's own: the triangles at rest */
export const REST_GROUP = {
  group: 1,
  bindings: { rest: { binding: 0, as: 'read', type: 'array<vec4f>' } }
} as const satisfies Group;

const VARIABLE: Record<Bound, string> = { uniform: 'var<uniform>', read: 'var<storage, read>', write: 'var<storage, read_write>', texture: 'var' };
const BUFFER: Record<Exclude<Bound, 'texture'>, GPUBufferBindingType> = { uniform: 'uniform', read: 'read-only-storage', write: 'storage' };

/** The shader's declaration of a group's variable */
export function declared<G extends Group>({ group, bindings }: G, name: keyof G['bindings'] & string): string {
  const stated = bindings[name];
  if (!stated) throw new Error(`No binding called ${name}`);
  return `@group(${group}) @binding(${stated.binding}) ${VARIABLE[stated.as]} ${name}: ${stated.type};`;
}

/** The entries of a group's layout on the device */
export function layoutEntries({ bindings }: Group): GPUBindGroupLayoutEntry[] {
  return Object.values(bindings).map(({ binding, as }) => (as === 'texture' ? { binding, visibility: COMPUTE, texture: { sampleType: 'float', viewDimension: '2d-array' } } : { binding, visibility: COMPUTE, buffer: { type: BUFFER[as] } }));
}

/** The entries of a bind group: what each of the group's variables is bound to */
export function bound<G extends Group>({ bindings }: G, resources: Record<keyof G['bindings'] & string, GPUBuffer | GPUTextureView>): GPUBindGroupEntry[] {
  return Object.entries<GPUBuffer | GPUTextureView>(resources).flatMap(([name, resource]) => {
    const stated = bindings[name];
    return stated ? [{ binding: stated.binding, resource: 'size' in resource ? { buffer: resource } : resource }] : [];
  });
}
