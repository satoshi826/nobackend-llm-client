// Parts for turning a value of unknown type (parsed JSON, a message from another page, a stored record, a thrown
// value) into the app's own types. A boundary builds its parser from these and hands on only what it parsed.

/** A plain object (not null, not an array); its fields are still unknown */
export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether v is one of the listed values; narrows it to their union */
export const isOneOf = <const T extends string | number>(list: readonly T[], v: unknown): v is T => list.some((x) => x === v);

/** A list of strings */
export const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** An object whose values are all strings */
export const isStringMap = (v: unknown): v is Record<string, string> => isRecord(v) && Object.values(v).every((x) => typeof x === 'string');

/** The text of a thrown value: its message when it has one, else the value as a string */
export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : isRecord(e) && typeof e.message === 'string' ? e.message : String(e));

/** A branch the types say cannot be reached: adding a member to the union makes each such branch a type error until it is handled */
export function assertNever(x: never): never {
  throw new Error(`Unexpected value: ${JSON.stringify(x)}`);
}

// Parts for reading JSON from outside into the app's own types: a field missing and a field of another shape read
// alike, as absent

/** v's fields; none when v is not a plain object */
export const fieldsOf = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});

/** v's items; none when v is not a list */
export const listOf = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);

/** v when it is a string */
export const stringOf = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** v's fields that item reads (those it gives undefined for are left out); none when v is not a plain object */
export function recordOf<T>(v: unknown, item: (x: unknown) => T | undefined): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [k, x] of Object.entries(fieldsOf(v))) {
    const read = item(x);
    if (read !== undefined) out[k] = read;
  }
  return out;
}

/** v's items that are strings */
export const stringsOf = (v: unknown): string[] => listOf(v).filter((x) => typeof x === 'string');

/** v when it is a boolean */
export const booleanOf = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);

/** v when it is a finite number */
export const finiteOf = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** A finite number from a JSON number or numeric string (model lists, balances, errors) */
export const numberOf = (v: unknown): number | undefined => finiteOf(typeof v === 'string' ? parseFloat(v) : v);
