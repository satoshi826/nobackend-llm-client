// What the core is at, told to the host before it begins: nothing can stop the core within a step, so a run stopped
// there is asked no more, and the host says what it was told last
let tell: ((what: string | undefined) => void) | undefined;
/** Where the script is that calls the core */
let where: (() => string) | undefined;
let now: { what: string; at: string } | undefined;

export function setTell(f: typeof tell): void {
  tell = f;
  now = undefined;
}
export function setWhere(f: typeof where): void {
  where = f;
}

/** Does a step that may take long, by its name */
export function doing<T>(what: string, work: () => T): T {
  if (!tell) return work();
  const around = now;
  now = around ? { ...around, what: `${around.what}: ${what}` } : { what, at: where?.() ?? '' };
  tell(now.what + now.at);
  try {
    return work();
  } finally {
    now = around;
    tell(around && around.what + around.at);
  }
}
