// The named attributes of a mesh, as Blender's Mesh.attributes gives them: those a script makes, and those that are the
// mesh itself (position, sharp_edge, …), its UV maps and its color attributes
import { UvLayer, type Row } from './columns';
import type { MeshData } from './mesh';

export const DOMAINS = ['POINT', 'EDGE', 'FACE', 'CORNER'] as const;
export type Domain = (typeof DOMAINS)[number];
/** How many numbers each type has for an element */
export const SIZES = { FLOAT: 1, INT: 1, BOOLEAN: 1, INT8: 1, FLOAT2: 2, INT32_2D: 2, FLOAT_VECTOR: 3 } as const;
export type AttributeType = keyof typeof SIZES;
export const isType = (x: unknown): x is AttributeType => typeof x === 'string' && x in SIZES;
export const isDomain = (x: unknown): x is Domain => DOMAINS.some((d) => d === x);

/** One a script made. By the name of one that is the mesh itself it only says that it was made: the mesh has the values */
export interface Attribute {
  name: string;
  type: AttributeType;
  domain: Domain;
  v: number[];
}
type Values = number[] | boolean[] | Row;
/** An attribute and where its values are */
export interface Held extends Omit<Attribute, 'v'> {
  v: Values;
}

export const domainSize = (me: MeshData, domain: Domain): number => ({ POINT: me.vertCount, EDGE: me.edges.length / 2, FACE: me.faceCount, CORNER: me.loopCount })[domain];

/** The names by which Subdivision Surface finds how far edges and vertices stay sharp */
export const CREASE_EDGE = 'crease_edge';
export const CREASE_VERT = 'crease_vert';

/** The name by which a mesh has the seams of its edges; one without seams has none of that name */
export const SEAM = 'uv_seam';
export const isSeam = ({ name, type, domain }: Omit<Attribute, 'v'>): boolean => name === SEAM && type === 'BOOLEAN' && domain === 'EDGE';
/** Whether each edge is a seam, to write in too */
export function seamsOf(me: MeshData): number[] {
  if (!me.attributes.some(isSeam)) addAttribute(me, SEAM, 'BOOLEAN', 'EDGE');
  return me.attributes.find(isSeam)?.v ?? [];
}

/** Those that are the mesh itself; one of flags or slots that are all off is not listed until it is made or set */
const BUILT_IN: (Omit<Held, 'v'> & { required?: true; of: (me: MeshData) => Values })[] = [
  { name: 'position', type: 'FLOAT_VECTOR', domain: 'POINT', required: true, of: (me) => me.co },
  { name: '.edge_verts', type: 'INT32_2D', domain: 'EDGE', required: true, of: (me) => me.edges },
  { name: '.corner_vert', type: 'INT', domain: 'CORNER', required: true, of: (me) => me.loopVert },
  { name: 'sharp_face', type: 'BOOLEAN', domain: 'FACE', of: (me) => me.sharpFace },
  { name: 'sharp_edge', type: 'BOOLEAN', domain: 'EDGE', of: (me) => me.sharpEdge },
  { name: CREASE_EDGE, type: 'FLOAT', domain: 'EDGE', of: (me) => me.crease },
  { name: 'material_index', type: 'INT', domain: 'FACE', of: (me) => me.materialIndex }
];
const builtIn = (name: string) => BUILT_IN.find((b) => b.name === name);
export const isBuiltIn = (name: string): boolean => builtIn(name) !== undefined;
export const isRequired = (name: string): boolean => builtIn(name)?.required ?? false;
/** Whether an attribute's values are on it, not in the mesh */
export const isOwn = ({ name }: Attribute): boolean => !isBuiltIn(name);

/** All but the color attributes */
export const attributesOf = (me: MeshData): Held[] => [
  ...me.uvLayers.map(({ name, uv }): Held => ({ name, type: 'FLOAT2', domain: 'CORNER', v: uv })),
  ...BUILT_IN.flatMap(({ of, required, name, type, domain }): Held[] => {
    const v = of(me);
    return required || v.some(Boolean) || me.attributes.some((a) => a.name === name) ? [{ name, type, domain, v }] : [];
  }),
  ...me.attributes.filter(isOwn)
];
export const attributeNames = (me: MeshData): string[] => [...attributesOf(me), ...me.colors].map((a) => a.name);

/** Adds one of zeros, under a name no other has. One of the mesh itself is made only as the mesh has it */
export function addAttribute(me: MeshData, name: string, type: AttributeType, domain: Domain): boolean {
  const own = builtIn(name);
  if (own && (own.type !== type || own.domain !== domain)) return false;
  if (type === 'FLOAT2' && domain === 'CORNER') me.uvLayers.push(new UvLayer(name, new Float32Array(me.loopCount * 2)));
  else me.attributes.push({ name, type, domain, v: [] });
  fitted(me);
  return true;
}

/** Takes one away, and with one that is the mesh itself what it says of it */
export function removeAttribute(me: MeshData, name: string): void {
  me.attributes = me.attributes.filter((a) => a.name !== name);
  if (name === 'sharp_face') me.sharpFace.fill(0);
  else if (name === 'sharp_edge') me.sharpEdge.fill(0);
  else if (name === CREASE_EDGE) me.crease.fill(0);
  else if (name === 'material_index') me.materialIndex.fill(0);
}

/** Zeros for the elements added since */
export function fitted(me: MeshData): void {
  for (const a of me.attributes) if (isOwn(a)) {
    const n = domainSize(me, a.domain) * SIZES[a.type];
    while (a.v.length < n) a.v.push(0);
  }
}
