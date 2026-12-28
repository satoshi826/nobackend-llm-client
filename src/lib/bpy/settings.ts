// What a table of settings read from Blender says of each: its kind, its default, and what it may be
// (modifier-rna.json, constraint-rna.json)

export interface PropRna {
  t: 'bool' | 'int' | 'float' | 'str' | 'enum' | 'ptr';
  d: unknown;
  items?: string[];
  flag?: boolean;
  min?: number;
  max?: number;
  fixed?: string;
}

const KINDS = new Set(['bool', 'int', 'float', 'str', 'enum', 'ptr']);
const isProp = (p: { t: string }): p is PropRna => KINDS.has(p.t);
/** Each type's settings as Blender 5.3 has them, with its defaults */
export const settingsRna = (rna: Record<string, Record<string, { t: string }>>): Record<string, Record<string, PropRna> | undefined> =>
  Object.fromEntries(Object.entries(rna).map(([type, props]) => [type, Object.fromEntries(Object.entries(props).filter((e): e is [string, PropRna] => isProp(e[1])))]));
/** A new one's settings: the defaults of its type */
export const defaultSettings = (rna: Record<string, PropRna> = {}): Map<string, unknown> => new Map(Object.entries(rna).map(([k, p]): [string, unknown] => [k, Array.isArray(p.d) ? p.d.slice() : p.d]));

/** A modifier's settings, read by name */
export class Settings {
  private readonly map: Map<string, unknown>;
  constructor(map: Map<string, unknown>) {
    this.map = map;
  }
  num(k: string): number {
    const v = this.map.get(k);
    return typeof v === 'number' ? v : 0;
  }
  bool(k: string): boolean {
    return this.map.get(k) === true;
  }
  str(k: string): string {
    const v = this.map.get(k);
    return typeof v === 'string' ? v : '';
  }
  nums(k: string): number[] {
    const v = this.map.get(k);
    return Array.isArray(v) ? v.map((x) => (typeof x === 'number' ? x : 0)) : [];
  }
  bools(k: string): boolean[] {
    const v = this.map.get(k);
    return Array.isArray(v) ? v.map((x) => x === true) : [];
  }
  get(k: string): unknown {
    return this.map.get(k);
  }
  /** These settings with some of them otherwise */
  with(more: Record<string, unknown>): Settings {
    return new Settings(new Map([...this.map, ...Object.entries(more)]));
  }
}
