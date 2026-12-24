// The short way over the boundary, for what a script does once for every vertex, face or corner. Python asks once for
// the way to read, set or call a name, then uses it with bare numbers; vectors and lists of elements lie in two arrays
// both sides hold. It gives undefined for what does not go this way (an error, None, a value of another kind), having
// changed nothing: Python then goes the long way (Session.call), which answers in full or says what is wrong
import type { Session } from './api';
import { isRecord, refOf, type Ref } from './values';

type Numbers = Float32Array | Int32Array;
/** An array.array of Python's, as Pyodide hands it over */
export interface SharedArray<T extends Numbers> {
  copy(): SharedArray<T>;
  getBuffer(): { data: T; release(): void };
}
/** Pyodide's memory moves when it grows, which leaves the old view of it empty */
class Shared<T extends Numbers> {
  private readonly array: SharedArray<T>;
  private view: { data: T; release(): void };
  constructor(given: SharedArray<T>) {
    this.array = given.copy();
    this.view = this.array.getBuffer();
  }
  get data(): T {
    if (!this.view.data.length) {
      this.view.release();
      this.view = this.array.getBuffer();
    }
    return this.view.data;
  }
}

/** What a function takes beside its element: nothing, a whole number, so many floats, one element, or so many elements */
type Takes = '' | 'int' | 'floats' | 'elem' | 'elems';
type Given = number | boolean | undefined;
type At = [h: number, i?: number, j?: number];

export class Quick {
  private readonly s: Session;
  private readonly floats: Shared<Float32Array>;
  private ints: Shared<Int32Array>;
  constructor(s: Session, floats: SharedArray<Float32Array>, ints: SharedArray<Int32Array>) {
    this.s = s;
    this.floats = new Shared(floats);
    this.ints = new Shared(ints);
  }

  /** A longer array for whole numbers in place of the one before */
  use(ints: SharedArray<Int32Array>): void {
    this.ints = new Shared(ints);
  }

  getter(t: string, name: string): (...at: At) => Given {
    return (h, i, j) => this.attempt(() => this.s.get(refTo(t, h, i, j), name));
  }
  /** Sets a number or True or False; or, for a vector, as many floats as it is given */
  setter(t: string, name: string, vector: boolean): (v: number | boolean, ...at: At) => Given {
    return (v, h, i, j) => this.attempt(() => this.s.set(refTo(t, h, i, j), name, vector ? this.given(Number(v)) : v, false));
  }
  /** A function, with a first argument that stays the same if it has one */
  caller(t: string, name: string, takes: Takes, first?: string): (v: number, ...at: At) => Given {
    const args = (v: number): unknown[] => {
      const elem = (h: number) => ({ $r: refTo('BMVert', h) });
      switch (takes) {
        case '':
          return [];
        case 'int':
          return [v];
        case 'floats':
          return [this.given(v)];
        case 'elem':
          return [elem(v)];
        case 'elems':
          return [Array.from(this.ints.data.subarray(0, v), elem)];
      }
    };
    return (v, h, i, j) => this.attempt(() => this.s.method(refTo(t, h, i, j), name, first === undefined ? args(v) : [first, ...args(v)], {}));
  }
  sizer(t: string, name: string): (...at: At) => Given {
    return (h, i, j) => this.attempt(() => this.s.list(refTo(t, h, i, j), name).size);
  }

  private given(n: number): number[] {
    const { data } = this.floats;
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(data[i] ?? 0);
    return out;
  }
  private attempt(run: () => unknown): Given {
    try {
      return this.give(run());
    } catch {
      return undefined;
    }
  }
  /** A number as it is, true for nothing, and how many there are of what lies in the arrays */
  private give(v: unknown): Given {
    if (v === undefined) return true;
    if (typeof v === 'number' || typeof v === 'boolean') return v;
    if (Array.isArray(v)) return this.lay(v);
    if (!isRecord(v)) return undefined;
    if ('$f' in v) return typeof v.$f === 'number' ? v.$f : undefined;
    if ('$r' in v) return this.lay([v]);
    return Array.isArray(v.v) ? this.lay(v.v, v.$m === 'Array' ? this.ints.data : this.floats.data) : undefined;
  }
  /** Numbers, or elements: one number for each, two for a corner of a face. Minus the room it takes when there is less */
  private lay(list: unknown[], into: Numbers = this.ints.data): Given {
    let n = 0;
    for (const x of list) {
      const r = typeof x === 'object' ? refOf(x) : undefined;
      if (r) {
        into[n++] = r.h;
        if (r.i !== undefined) into[n++] = r.i;
      } else if (typeof x === 'number') into[n++] = x;
      else return undefined;
    }
    return n > into.length ? -n : n;
  }
}

const refTo = (t: string, h: number, i?: number, j?: number): Ref => {
  const r: Ref = { h, t };
  if (i !== undefined) r.i = i;
  if (j !== undefined) r.j = j;
  return r;
};
