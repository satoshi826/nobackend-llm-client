// The elements that wait to be worked on, by what each costs
interface Node<T> {
  of: T;
  cost: number;
  at: number;
}
/** The elements by cost, the lowest first; which of equal ones comes first shows in the results */
export class Heap<T> {
  private tree: Node<T>[] = [];
  private nodes = new Map<T, Node<T>>();
  private place(n: Node<T>, at: number): void {
    this.tree[at] = n;
    n.at = at;
  }
  private up(n: Node<T>): void {
    while (n.at) {
      const { at } = n;
      const parent = this.tree[(at - 1) >> 1];
      if (!parent || parent.cost < n.cost) return;
      this.place(n, parent.at);
      this.place(parent, at);
    }
  }
  private down(n: Node<T>): void {
    for (;;) {
      const { at } = n;
      let least = n;
      for (const child of [this.tree[2 * at + 1], this.tree[2 * at + 2]]) if (child && child.cost < least.cost) least = child;
      if (least === n) return;
      this.place(n, least.at);
      this.place(least, at);
    }
  }
  add(of: T, cost: number): void {
    const n = { of, cost, at: this.tree.length };
    this.nodes.set(of, n);
    this.tree.push(n);
    this.up(n);
  }
  get first(): Node<T> | undefined {
    return this.tree[0];
  }
  has(of: T): boolean {
    return this.nodes.has(of);
  }
  /** Whether the element waits; its cost is asked for only then */
  update(of: T, cost: () => number): boolean {
    const n = this.nodes.get(of);
    if (!n) return false;
    const was = n.cost;
    n.cost = cost();
    if (n.cost < was) this.up(n);
    else if (n.cost > was) this.down(n);
    return true;
  }
  /** Takes an element out, wherever it waits; one that does not is left */
  delete(of: T): void {
    const n = this.nodes.get(of);
    if (!n) return;
    const last = this.tree.pop();
    this.nodes.delete(of);
    if (!last || n === last) return;
    this.place(last, n.at);
    this.up(last);
    this.down(last);
  }
}
