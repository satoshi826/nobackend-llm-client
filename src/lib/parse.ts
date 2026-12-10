// Parts for turning a value of unknown type (parsed JSON, a message from another page, a stored record, a thrown
// value) into the app's own types. A boundary builds its parser from these and hands on only what it parsed.

/** A plain object (not null, not an array); its fields are still unknown */
export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether v is one of the listed values; narrows it to their union */
export const isOneOf = <const T extends string | number>(list: readonly T[], v: unknown): v is T => list.some((x) => x === v);

/** The text of a thrown value: its message when it has one, else the value as a string */
export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : isRecord(e) && typeof e.message === 'string' ? e.message : String(e));

/** A branch the types say cannot be reached: adding a member to the union makes each such branch a type error until it is handled */
export function assertNever(x: never): never {
  throw new Error(`Unexpected value: ${JSON.stringify(x)}`);
}
