// The items a node holds of its own: what a Capture Attribute takes, the choices of a menu, what a zone passes on. Each gives its
// node sockets, or the node its zone begins with (node-items.json, read from Blender)
import TABLE from './node-items.json';
import MENUS from './node-menus.json';
import type { Sockets, SocketType } from './scene';

export interface NodeItem {
  /** What its sockets are known by */
  id: number;
  name: string;
  /** Blender's name for the type of its socket; none where a setting of the node says it for all */
  type: string;
  props: Map<string, unknown>;
}
export interface NodeItems {
  all: NodeItem[];
  /** What the next one is known by. The lists of a For Each zone count together */
  count: { next: number };
}
const SIDES = ['inputs', 'outputs'] as const;
/** What the sockets of a list are called before their number, and the one they stand before: at the end without one */
type Places = Partial<Record<(typeof SIDES)[number], { as: string; before?: string }>>;
export interface ItemKind extends Places {
  /** Blender's types of an item and of the list */
  class: string;
  of: string;
  /** Those of the node the zone begins with */
  there?: Places;
  /** The property that says the type of an item, and which it takes: with Blender's name and number for each, where these are not the usual ones */
  type?: string;
  types?: string[] | Record<string, { as: string; n: number }>;
  /** What stands before the number that tells two of a name apart; none where they are called by their place */
  apart?: string;
  /** Whether names are kept to what a formula or a path may hold */
  plain?: boolean;
  /** The property of the node that says which is active */
  active?: string;
  props?: Record<string, { t: string; d: unknown; of?: Record<string, number> }>;
  /** The items a new node has */
  start?: { name: string; type: string }[];
  /** The inputs that are called otherwise, by the numbers of their items, or with their types: their outputs have no number */
  other?: Record<string, string>;
  /** Its inputs take the names of what is asked for; a color has its alpha beside it */
  asks?: boolean;
  alpha?: boolean;
}
interface Holder {
  lists: Record<string, ItemKind | undefined>;
  begin?: string;
  paired?: Sockets;
  together?: boolean;
}
const HOLDERS: Record<string, Holder | undefined> = TABLE.nodes;
const TYPES: Record<string, { is: Omit<SocketType, 'n' | 'id'>; label: string; as: string; n: number } | undefined> = TABLE.sockets;

/** The number of each choice of the menus a type of node has, by the identifiers of its inputs (scripts/bpy-diff/dna.py). Those
 * of a Menu Switch are the items it starts with */
export const NODE_MENUS: Record<string, Record<string, Record<string, number>> | undefined> = MENUS;

export const holderOf = (idname: string): Holder | undefined => HOLDERS[idname];
export const ITEM_KINDS = Object.values(HOLDERS).flatMap((h) => Object.values(h?.lists ?? {}).flatMap((k) => k ?? []));
export const ITEM_LISTS = [...new Set(Object.values(HOLDERS).flatMap((h) => Object.keys(h?.lists ?? {})))];
/** The type of the node that ends a zone, by that of the one it begins with */
export const endOf = (idname: string): string | undefined => Object.keys(HOLDERS).find((k) => HOLDERS[k]?.begin === idname);
export const itemKind = (idname: string, list: string): ItemKind | undefined => HOLDERS[idname]?.lists[list];
/** The types an item can have: Blender's name in the list, and in a file its number */
export const typesOf = ({ types }: ItemKind): Map<string, { as: string; n: number }> =>
  new Map(Array.isArray(types) ? types.flatMap((t) => (TYPES[t] ? [[t, TYPES[t]] as const] : [])) : Object.entries(types ?? {}));

/** The items a new node of a type has */
export function startItems(idname: string): Map<string, NodeItems> | undefined {
  const holder = HOLDERS[idname];
  if (!holder) return undefined;
  const shared = { next: 0 };
  return new Map(Object.entries(holder.lists).map(([list, kind]) => {
    const start = kind?.start ?? [];
    const count = holder.together ? shared : { next: 0 };
    count.next += start.length;
    return [list, { all: start.map(({ name, type }, id) => newItem(kind, id, name, type)), count }];
  }));
}
export const newItem = (kind: ItemKind | undefined, id: number, name: string, type: string): NodeItem => ({ id, name, type, props: new Map(Object.entries(kind?.props ?? {}).map(([k, { d }]) => [k, d])) });

/** The name an item gets when it is given one */
export function itemName(kind: ItemKind, { all }: NodeItems, wanted: string, item?: NodeItem, type = item?.type ?? ''): string {
  if (kind.apart === undefined) return '';
  const others = new Set(all.flatMap((x) => (x === item ? [] : [x.name])));
  const plain = !kind.plain ? wanted : kind.props?.structure_type ? wanted.replace(/[!-&(-/:-@[-^{-~]|^ | $/g, '_') : wanted.replace(/^(?=[^A-Za-z_])/, '_').replace(/[-. ]/g, '_').replace(/\W/g, '');
  const name = plain || TYPES[type]?.label || 'Item';
  if (!others.has(name)) return name;
  const [, stem = name, digits = '0'] = new RegExp(`^(.*)\\${kind.apart}(\\d+)$`).exec(name) ?? [];
  for (let n = Number(digits) + 1; ; n++) {
    const next = `${stem}${kind.apart}${String(n).padStart(3, '0')}`;
    if (!others.has(next)) return next;
  }
}

/** The list a link to an empty socket of a node adds an item to, and the type of that item, by the type of what is linked: the first that takes it. there: the node is the one a zone begins with */
export function listFor(idname: string, there: boolean, side: (typeof SIDES)[number], empty: string, t: string): { list: string; type: string } | undefined {
  for (const [list, kind] of Object.entries(HOLDERS[idname]?.lists ?? {})) {
    if (!kind || (there ? kind.there : kind)?.[side]?.before !== empty) continue;
    const type = kind.type === undefined ? '' : [...typesOf(kind).keys()].find((k) => TYPES[k]?.is.t === t);
    if (type !== undefined) return { list, type };
  }
  return undefined;
}
/** The name of an item a link adds: a formula calls it by a letter, the first of the name or the next one that is free */
export function linkedName({ plain, props }: ItemKind, { all }: NodeItems, name: string): string {
  if (!plain || props?.structure_type) return name;
  let at = name.toLowerCase().charCodeAt(0);
  while (all.some((x) => x.name === String.fromCharCode(at))) at++;
  return String.fromCharCode(at);
}

/** The sockets of a node with those of its items. base: the ones of its type, where those of a new node's items say what the others are, if their type does not. there: it is the one a zone begins with */
export function withItems(base: Sockets, idname: string, items: ReadonlyMap<string, NodeItems>, there: boolean): Sockets {
  const lists = Object.entries(HOLDERS[idname]?.lists ?? {}).flatMap(([name, kind]) => {
    const list = items.get(name);
    return kind && list ? [{ kind, list, places: there ? kind.there : kind }] : [];
  });
  const [inputs = [], outputs = []] = SIDES.map((side) => {
    let all = base[side];
    for (const { kind, list, places } of lists) {
      const place = places?.[side];
      if (!place) continue;
      const own = all.filter((s) => s.id.startsWith(`${place.as}_`));
      all = all.filter((s) => !own.includes(s));
      const at = all.findIndex((s) => s.id === place.before);
      all.splice(at < 0 ? all.length : at, 0, ...list.all.flatMap((x, i): SocketType[] => {
        const other = kind.other?.[`${x.id} ${x.type}`] ?? kind.other?.[x.id];
        const id = other === undefined ? `${place.as}_${x.id}` : side === 'inputs' ? other : place.as;
        const like = (kind.asks && side === 'inputs' ? TYPES.STRING : TYPES[x.type])?.is ?? own[0] ?? { t: 'CUSTOM' };
        const made = { ...like, n: kind.apart === undefined ? String(i) : x.name, id };
        return kind.alpha && side === 'outputs' && x.type === 'RGBA' ? [made, { n: `${x.name} Alpha`, id: `${id}_Alpha`, t: 'VALUE', d: 0 }] : [made];
      }));
    }
    return all;
  });
  return { inputs, outputs };
}
