// The arguments of an operator call
import type { Session } from '../api';
import { BMVert, KINDS, type BMElem } from '../bmesh';
import { at, identity, type Mat4, type Vec3 } from '../math';
import { BpyError, unsupported } from '../scene';
import OP_ARGS from '../op-args.json';
import { bool, enumOf, int, isRecord, matrix, num, pyType, str, vec3 } from '../values';

/** Blender's argument names (written by scripts/bpy-diff/op-args.py) */
export const ARGS: { ops: Record<string, string[] | undefined>; bmesh: Record<string, string[] | undefined> } = OP_ARGS;

const CONVERTING = 'Converting py args to operator properties:';

/** The arguments a script gave: not the BMesh a bmesh operator works on, nor what the Python side adds */
const given = (k: string): boolean => k !== 'bm' && !k.startsWith('_');

/** The arguments of one operator call: each is read by name with its Blender default; done() fails on one nothing read */
export class OpArgs {
  private left: Set<string>;
  /** The arguments that came as a whole Python float, which a whole number or a boolean does not take */
  private floats: Set<unknown>;
  readonly op: string;
  readonly kw: Record<string, unknown>;
  readonly s: Session;
  constructor(op: string, kw: Record<string, unknown>, s: Session) {
    this.op = op;
    this.kw = kw;
    this.s = s;
    this.left = new Set(Object.keys(kw).filter(given));
    this.floats = new Set(Array.isArray(kw._floats) ? kw._floats : []);
  }
  /** How Blender names an argument in the error for its value */
  private what(name: string): string {
    if (this.op.startsWith('bmesh.ops.')) return `${this.op.slice(10)}: keyword "${name}"`;
    const [module = '', op = ''] = this.op.split('.');
    return `${CONVERTING} ${module.toUpperCase()}_OT_${op}.${name}`;
  }
  /** The same for an enum, which it does not name */
  private whatEnum(name: string): string {
    return this.op.startsWith('bmesh.ops.') ? this.what(name) : CONVERTING;
  }
  take(name: string): unknown {
    this.left.delete(name);
    const v = this.kw[name];
    return v === undefined ? undefined : this.s.arg(v);
  }
  /** An argument that changes nothing this bpy makes (animation, skins): taken whatever it is */
  any(name: string): void {
    this.take(name);
  }
  /** The keyword arguments not taken yet */
  remaining(): string[] {
    return [...this.left];
  }
  num(name: string, d: number, min = -Infinity, max = Infinity): number {
    const v = this.take(name);
    return v === undefined ? d : Math.min(max, Math.max(min, num(v, this.what(name))));
  }
  int(name: string, d: number, min = -Infinity, max = Infinity): number {
    const v = this.take(name);
    return v === undefined ? d : Math.min(max, Math.max(min, int(v, this.what(name), this.floats.has(name))));
  }
  bool(name: string, d: boolean): boolean {
    const v = this.take(name);
    return v === undefined ? d : bool(v, this.what(name), this.floats.has(name));
  }
  str(name: string, d: string): string {
    const v = this.take(name);
    return v === undefined ? d : str(v, this.what(name));
  }
  vec(name: string, d: Vec3): Vec3 {
    const v = this.take(name);
    return v === undefined ? [...d] : vec3(v, this.what(name));
  }
  matrix(name: string): Mat4 {
    const v = this.take(name);
    return v === undefined ? identity() : matrix(v, this.what(name));
  }
  /** An enum, with the values this supports: another of Blender's values fails as not supported */
  enum<T extends string>(name: string, items: readonly T[], d: T, supported: readonly T[] = items): T {
    const v = this.take(name);
    if (v === undefined) return d;
    const e = enumOf(v, items, this.whatEnum(name));
    if (!supported.includes(e)) throw unsupported(`${this.op}(${name}='${e}')`, `Supported: ${supported.map((x) => `'${x}'`).join(', ')}.`);
    return e;
  }
  /** A set of an enum's values */
  flags<T extends string>(name: string, items: readonly T[]): Set<T> {
    const v = this.take(name);
    if (v === undefined) return new Set();
    if (!Array.isArray(v)) throw new BpyError('TypeError', `${this.what(name).replace(`${CONVERTING} `, `${CONVERTING}, `)} expected a set, not a ${pyType(v)}`);
    const given: unknown[] = v;
    for (const x of given) if (typeof x === 'string' && !items.some((i) => i === x)) throw new BpyError('ValueError', `${CONVERTING}: '${x}' not found in (${items.map((i) => `'${i}'`).join(', ')})`);
    return new Set(given.map((x) => enumOf(x, items, this.what(name))));
  }
  /** An argument Blender has that this takes only at its default */
  onlyDefault(name: string, d: unknown, hint: string): void {
    const v = this.take(name);
    if (v !== undefined && JSON.stringify(v) !== JSON.stringify(d)) throw unsupported(`${this.op}(${name}=${JSON.stringify(v)})`, hint);
  }
  elems<T extends BMElem>(name: string, cls: new (...a: never[]) => T): T[] {
    return this.listed(name, (x): x is T => x instanceof cls, KINDS.filter((k) => k.cls === cls));
  }
  geom(name: string): BMElem[] {
    return this.listed(name, (x): x is BMElem => KINDS.some((k) => x instanceof k.cls), KINDS);
  }
  /** A list of elements of some kinds, each of them once */
  private listed<T extends BMElem>(name: string, fits: (x: unknown) => x is T, kinds: typeof KINDS): T[] {
    const v = this.take(name);
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) throw new BpyError('TypeError', `${this.op}: keyword "${name}" expected a list of elements`);
    const names = kinds.map((k) => k.name).join('/');
    const seen = new Set<T>();
    for (const x of v) {
      if (!fits(x)) throw new BpyError('TypeError', `${name}: expected (${names}), not '${KINDS.find((k) => x instanceof k.cls)?.name ?? pyType(x)}'`);
      if (seen.has(x)) throw new BpyError('ValueError', `${name}: found the same (${names}) used multiple times`);
      seen.add(x);
    }
    return [...seen];
  }
  /** A dictionary of vertices by vertex, which comes as its pairs */
  verts(name: string): [BMVert, BMVert][] {
    const v = this.take(name);
    if (v === undefined) return [];
    const pairs = Array.isArray(v) ? v.filter((x): x is [BMVert, BMVert] => Array.isArray(x) && x.length === 2 && x.every((y) => y instanceof BMVert)) : [];
    if (!Array.isArray(v) || pairs.length < v.length) throw new BpyError('TypeError', `${this.op}: keyword "${name}" expected a dictionary of BMVert by BMVert`);
    return pairs;
  }
  /** The arguments of an operator this one is made of, given to it as a dictionary: TRANSFORM_OT_translate={'value': …} */
  part(op: string): OpArgs {
    const [module = '', name = ''] = op.split('.');
    const v = this.take(`${module.toUpperCase()}_OT_${name}`);
    const kw = isRecord(v) ? v : {};
    checkArgs(op, kw, ARGS.ops[op]);
    return new OpArgs(op, kw, this.s);
  }
  /** An argument of Blender's that is not read is one this does not do */
  done(): void {
    const [k] = this.left;
    if (k !== undefined) throw unsupported(`${this.op}(${k}=…)`, 'Leave it out.');
  }
}

/** Fails on an argument the operator does not have before it acts, as Blender does, naming the one most likely meant */
export function checkArgs(op: string, kw: Record<string, unknown>, known: string[] = []): void {
  const k = Object.keys(kw).find((x) => given(x) && !known.includes(x));
  if (k === undefined) return;
  const near = nearestName(k, known);
  const hint = near ? ` Did you mean "${near}"?` : '';
  throw new BpyError('TypeError', op.startsWith('bmesh.ops.') ? `${op}: keyword "${k}" is invalid for this operator.${hint}` : `Converting py args to operator properties:: keyword "${k}" unrecognized.${hint}`);
}

/** The known name closest to a wrong one: one holds the other, they share a word, or few letters differ */
function nearestName(wrong: string, known: string[]): string | undefined {
  const words = (x: string): string[] => x.toLowerCase().split('_').filter(Boolean);
  const same = (a: string, b: string): boolean => a === b || (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a)));
  let best: { name: string; score: number } | undefined;
  for (const name of known) {
    const ws = words(name);
    const shared = words(wrong).filter((w) => ws.some((v) => same(w, v))).length;
    const d = editDistance(wrong, name);
    const score = (wrong.includes(name) || name.includes(wrong) ? 3 : 0) + shared * 2 + (d <= Math.max(2, wrong.length / 4) ? 3 - d / 2 : 0);
    if (score > 0 && (!best || score > best.score)) best = { name, score };
  }
  return best?.name;
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(at(row, j) + 1, at(next, j - 1) + 1, at(row, j - 1) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return at(row, b.length);
}
