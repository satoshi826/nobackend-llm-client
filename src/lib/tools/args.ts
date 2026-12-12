// A tool's arguments, defined once: the JSON Schema the model is sent, and the parse a call's arguments go through in
// the tool's prepare. What does not fit goes back to the model naming what was wrong and what the tool takes, instead
// of running the tool on what the model did not mean. The parse checks types, enums, required and unknown parameters at
// every depth (an unknown one is refused at the top and dropped inside an object); an optional parameter given as null
// is left out (some models send null for what they leave out). minimum and maximum bring an integer into range;
// maxItems is only told, what more items mean being the tool's to say
import { TranslatedError } from '../i18n';
import { isOneOf, isRecord } from '../parse';
import { t } from './messages';

/** A JSON Schema as it is sent */
export type JsonSchema = Record<string, unknown>;

/**
 * One parameter: the JSON Schema it is sent as, and the reading of a value given for it (name: how a refusal names it);
 * missing: what a call without it is told after its name, the next step (e.g. that an empty string deletes)
 */
export interface Param<T, Optional extends boolean = boolean> {
  readonly schema: JsonSchema;
  readonly optional: Optional;
  readonly read: (v: unknown, name: string) => T;
  readonly missing?: () => string;
}

type Shape = Record<string, Param<unknown>>;
type ValueOf<P> = P extends Param<infer T> ? T : never;
type Flat<T> = { [K in keyof T]: T[K] };
/** What an object of these parameters is read as: an optional one may be absent */
export type Fields<S extends Shape> = Flat<
  { [K in keyof S as S[K]['optional'] extends true ? never : K]: ValueOf<S[K]> } & { [K in keyof S as S[K]['optional'] extends true ? K : never]?: ValueOf<S[K]> }
>;

/** A tool's arguments: the JSON Schema it is sent as (the tool's parameters), and a call's read by it */
export interface Args<T> {
  readonly schema: JsonSchema;
  /** Throws a TranslatedError saying what does not fit */
  readonly parse: (raw: unknown) => T;
}

const param = <T>(schema: JsonSchema, read: (v: unknown, name: string) => T): Param<T, false> => ({ schema, optional: false, read });
const told = (description: string | undefined) => (description === undefined ? {} : { description });
const misfit = (key: 'check.string' | 'check.number' | 'check.integer' | 'check.boolean' | 'check.array' | 'check.object', name: string) =>
  new TranslatedError(() => t(key, { name }));

export const string = (o: { description?: string; missing?: () => string } = {}): Param<string, false> => ({
  ...param({ type: 'string', ...told(o.description) }, (v, name) => {
    if (typeof v !== 'string') throw misfit('check.string', name);
    return v;
  }),
  missing: o.missing
});

/** A string, one of `values` */
export function oneOf<const E extends string>(values: readonly E[], o: { description?: string } = {}): Param<E, false> {
  return param({ type: 'string', enum: [...values], ...told(o.description) }, (v, name) => {
    if (typeof v !== 'string') throw misfit('check.string', name);
    if (!isOneOf(values, v)) throw new TranslatedError(() => t('check.enum', { name, values: values.map((x) => JSON.stringify(x)).join(', ') }));
    return v;
  });
}

export const number = (o: { description?: string } = {}): Param<number, false> =>
  param({ type: 'number', ...told(o.description) }, (v, name) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw misfit('check.number', name);
    return v;
  });

export const integer = ({ minimum = -Infinity, maximum = Infinity, description }: { minimum?: number; maximum?: number; description?: string } = {}): Param<number, false> =>
  param(
    { type: 'integer', ...(minimum > -Infinity ? { minimum } : {}), ...(maximum < Infinity ? { maximum } : {}), ...told(description) },
    (v, name) => {
      if (typeof v !== 'number' || !Number.isInteger(v)) throw misfit('check.integer', name);
      return Math.min(maximum, Math.max(minimum, v));
    }
  );

export const boolean = (o: { description?: string } = {}): Param<boolean, false> =>
  param({ type: 'boolean', ...told(o.description) }, (v, name) => {
    if (typeof v !== 'boolean') throw misfit('check.boolean', name);
    return v;
  });

/** A value of any type, taken as it is: the tool reads it */
export const untyped = (): Param<unknown, false> => param({}, (v) => v);

export function array<T>(items: Param<T>, o: { maxItems?: number; description?: string } = {}): Param<T[], false> {
  return param({ type: 'array', items: items.schema, ...(o.maxItems === undefined ? {} : { maxItems: o.maxItems }), ...told(o.description) }, (v, name) => {
    if (!Array.isArray(v)) throw misfit('check.array', name);
    const list: unknown[] = v;
    return list.map((x, i) => items.read(x, `${name}[${i}]`));
  });
}

/** An object with keys of any name, each value read by `values` */
export function record<T>(values: Param<T>, o: { description?: string } = {}): Param<Record<string, T>, false> {
  return param({ type: 'object', additionalProperties: values.schema, ...told(o.description) }, (v, name) => {
    if (!isRecord(v)) throw misfit('check.object', name);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, values.read(x, `${name}.${k}`)]));
  });
}

const objectSchema = (shape: Shape): JsonSchema => {
  const required = Object.entries(shape)
    .filter(([, p]) => !p.optional)
    .map(([k]) => k);
  return { type: 'object', properties: Object.fromEntries(Object.entries(shape).map(([k, p]) => [k, p.schema])), ...(required.length ? { required } : {}) };
};

/**
 * The fields of `v` read by the parameters of `shape`, in the order given, then the first required one missing
 * (prefix: put before a field's name in a refusal; unknown: what a field the shape does not have gets)
 */
function fields<S extends Shape>(shape: S, v: Record<string, unknown>, prefix: string, unknown: (name: string) => void): Fields<S> {
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    const p = Object.hasOwn(shape, k) ? shape[k] : undefined;
    if (!p) unknown(k);
    else if (x !== null || !p.optional) out[k] = p.read(x, prefix + k);
  }
  const missing = Object.entries(shape).find(([k, p]) => !p.optional && !Object.hasOwn(out, k));
  if (missing) {
    const [k, { missing: why }] = missing;
    const name = prefix + k;
    throw new TranslatedError(() => (why ? t('check.missingWhy', { name, why: why() }) : t('check.missing', { name })));
  }
  // The one assertion: each field was read by its own parameter above, which the types cannot follow through the loop
  // oxlint-disable-next-line typescript/consistent-type-assertions -- see above
  return out as Fields<S>;
}

/** An object of these parameters, inside a tool's arguments (a field it does not have is dropped) */
export function object<S extends Shape>(shape: S): Param<Fields<S>, false> {
  return param(objectSchema(shape), (v, name) => {
    if (!isRecord(v)) throw misfit('check.object', name);
    return fields(shape, v, `${name}.`, () => undefined);
  });
}

export const optional = <T>(p: Param<T>): Param<T, true> => ({ ...p, optional: true });

/**
 * The arguments of the tool named `tool`, which refusals name. withheld: parameters it takes in another setup but not
 * in this one (left out of shape): what a call that gives one is told instead of "unknown parameter", why and the next
 * step (e.g. reference images with an image model that takes none)
 */
export function args<S extends Shape>(tool: string, shape: S, withheld: Record<string, () => string> = {}): Args<Fields<S>> {
  const params = Object.entries(shape);
  const takes = () => (params.length ? params.map(([n, p]) => (p.optional ? n : t('check.requiredName', { name: n }))).join(', ') : t('check.none'));
  return {
    schema: objectSchema(shape),
    parse(raw) {
      const v = raw ?? {};
      if (!isRecord(v)) throw new TranslatedError(() => t('check.notObject', { tool, params: takes() }));
      return fields(shape, v, '', (name) => {
        throw new TranslatedError((Object.hasOwn(withheld, name) ? withheld[name] : undefined) ?? (() => t('check.unknown', { name, tool, params: takes() })));
      });
    }
  };
}
