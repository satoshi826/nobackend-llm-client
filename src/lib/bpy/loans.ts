// The columns of meshes that Python has (columns.ts), so that it reads and writes their elements without a call: whose
// each is, to take it from Python once the mesh has other numbers in its place
import { Shared, type MakeArray, type Row, type SharedArray } from './columns';
import type { MeshData } from './mesh';
import type { Mesh } from './scene';

export type ColumnName = keyof MeshData['columns'] | 'uv';
interface Column {
  lent: boolean;
  lend(make: MakeArray): SharedArray<Row> | undefined;
  takeBack(): void;
}
/** What Python is given of a mesh, by its handle: nothing for a mesh without numbers there or that is gone */
export interface Lending {
  /** A column of its own; of a UV map, by the map's number */
  lend(h: number, name: ColumnName, layer?: number): SharedArray<Row> | undefined;
  /** A copy of an attribute of all elements of a kind, for what no column has */
  give(h: number, kind: string, attr: string): SharedArray<Row> | undefined;
}
/** Python lets go of its array for a column: by its name, the mesh's handle and the number of the UV map */
export type Forget = (name: ColumnName, h: number, layer?: number) => void;

interface Loan {
  mesh: Mesh;
  name: ColumnName;
  h: number;
  layer: number | undefined;
  column: Column;
}
const columnOf = ({ mesh: { data }, name, layer = 0 }: Omit<Loan, 'column'>): Column | undefined => (name === 'uv' ? data.uvLayers[layer]?.column : data.columns[name]);

export class Loans {
  private readonly make: MakeArray;
  private readonly forget: Forget;
  /** Python sets the first number when it has moved vertices, the second when it has written anything else */
  private readonly wrote: Shared<Int32Array>;
  private loans: Loan[] = [];
  constructor(wrote: SharedArray<Int32Array>, make: MakeArray, forget: Forget) {
    this.wrote = new Shared(wrote);
    this.make = make;
    this.forget = forget;
  }

  /** Python's array for a column, if it can have it */
  lend(mesh: Mesh, name: ColumnName, h: number, layer?: number): SharedArray<Row> | undefined {
    const column = columnOf({ mesh, name, h, layer });
    const array = column?.lend(this.make);
    if (column && array) this.loans.push({ mesh, name, h, layer, column });
    return array;
  }
  /** An array of Python's with a row's numbers, which is Python's alone */
  give(row: Row): SharedArray<Row> | undefined {
    if (row instanceof Float64Array) return undefined;
    const array = row instanceof Float32Array ? this.make('f', row.length) : row instanceof Int32Array ? this.make('i', row.length) : this.make('B', row.length);
    const view = array.getBuffer();
    view.data.set(row);
    view.release();
    return array;
  }
  /** Takes from Python what its mesh no longer has, or has elsewhere */
  settle(): void {
    for (const l of this.loans) if (l.mesh.removed || columnOf(l) !== l.column) l.column.takeBack();
    const over = this.loans.filter((l) => !l.column.lent);
    if (!over.length) return;
    this.loans = this.loans.filter((l) => l.column.lent);
    for (const { name, h, layer } of over) this.forget(name, h, layer);
  }
  /** What Python wrote since this was last asked */
  written(): 'nothing' | 'places' | 'more' {
    const [places, more] = this.wrote.data;
    if (!places && !more) return 'nothing';
    this.wrote.data.fill(0);
    return more ? 'more' : 'places';
  }
}
