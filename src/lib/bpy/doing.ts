// What the core is at, told to the host before it begins: nothing can stop the core within a step, so a run stopped
// there is asked no more, and the host says what it was told last
let tell: ((what: string | undefined) => void) | undefined;
let now: string | undefined;

export function setTell(f: typeof tell): void {
  tell = f;
  now = undefined;
}

/** Does a step that may take long, by its name */
export function doing<T>(what: string, work: () => T): T {
  if (!tell) return work();
  const around = now;
  now = around === undefined ? what : `${around}: ${what}`;
  tell(now);
  try {
    return work();
  } finally {
    now = around;
    tell(now);
  }
}
