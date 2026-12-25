// The scene's frame, as what evaluates a mesh reads it: a Wave modifier moves with time, and nothing else it is given
// says what the time is

/** The frame with what it has beyond its whole number */
export const clock = { frame: (): number => 1 };

/** Runs something as at another frame: an export evaluates modifiers at frame 0, as Blender's does */
export function atFrame<T>(frame: number, run: () => T): T {
  const now = clock.frame;
  clock.frame = () => frame;
  try {
    return run();
  } finally {
    clock.frame = now;
  }
}
