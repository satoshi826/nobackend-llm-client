// What is selected: objects, one of them active. The active one is what the panels show and edit; a tool acts on
// them all. A selection only names objects; it is checked against the scene where it is used.

export interface Selection {
  readonly ids: readonly string[];
  /** One of `ids`, or null when none is */
  readonly active: string | null;
}

export const NOTHING: Selection = { ids: [], active: null };

/** The object alone (null: nothing) */
export const only = (id: string | null): Selection => (id ? { ids: [id], active: id } : NOTHING);

/** The object taken out if it is in, else added and made active (a press with Shift) */
export function toggled(s: Selection, id: string): Selection {
  if (!s.ids.includes(id)) return { ids: [...s.ids, id], active: id };
  const ids = s.ids.filter((x) => x !== id);
  return { ids, active: s.active === id ? (ids[ids.length - 1] ?? null) : s.active };
}

/** The objects added to the selection; the active one stays, or is the first of them when there was none */
export function added(s: Selection, ids: readonly string[]): Selection {
  const more = ids.filter((id) => !s.ids.includes(id));
  return more.length === 0 ? s : { ids: [...s.ids, ...more], active: s.active ?? more[0] ?? null };
}

/** The selection with only the objects `keep` accepts (those still in the scene) */
export function within(s: Selection, keep: (id: string) => boolean): Selection {
  const ids = s.ids.filter(keep);
  if (ids.length === s.ids.length) return s;
  return { ids, active: s.active !== null && ids.includes(s.active) ? s.active : (ids[ids.length - 1] ?? null) };
}
