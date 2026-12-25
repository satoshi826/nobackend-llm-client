// What clock.js gives a module that imports it
type Tick = (timeOfDay: number) => void;
/** Starts what calls tick, and returns what stops it */
export type Ticks = (tick: Tick) => () => void;
export const ownTicks: Ticks;
export function workerTicks(tick: Tick, port?: MessagePort): () => void;
/** Time as the app runs: what it was suspended for does not count */
export interface Clock {
  /** The ms since its start, held or not */
  now(): number;
  /** Runs fn once ms have gone by, not held; returns what cancels it */
  after(ms: number, fn: () => void): () => void;
  /** Its waits stop, until as many releases */
  hold(): void;
  release(): void;
  /** The end of it: its waits never come */
  stop(): void;
}
export function awakeClock(ticks?: Ticks, later?: (ms: number) => void): Clock;
