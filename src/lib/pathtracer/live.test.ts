import { BoxGeometry, Mesh, MeshStandardMaterial, PointLight, Scene as ThreeScene } from 'three';
import { describe, expect, it } from 'vitest';
import { extractScene } from './extract.ts';
import { CARRIED_MOST, CHANGING_MOST, finished, FRAME_MS, inTurn, liveWith, STARTING, STILL_AT } from './live.ts';
import type { Camera, RenderOptions, Scene } from './scene.ts';
import { cornell } from './test-scenes.ts';

const { scene, camera } = cornell();
const picture = { width: 1, height: 1, samples: 2, bounces: 4 };
const look = { exposure: 1, neutral: true };

/** What stands for a renderer, a history and a denoiser: buffers are their names, and what was asked is kept */
function parts(small: 'none' | 'one' | 'two' | 'timed' = 'none', standing?: number, first?: number) {
  const samples: number[] = [];
  const joins: { samples: number; seen: string; most: number; share: number }[] = [];
  const asked: RenderOptions[] = [];
  const drawn: Scene[] = [];
  const rays: (number | undefined)[] = [];
  const shown: string[] = [];
  const dropped: string[] = [];
  let guides = 0;
  // (how wide the first surfaces were asked for)
  const wide: number[] = [];
  const lifts: string[] = [];
  const clock = { now: 0 };
  let destroyed = false;
  const renderer = {
    render(scene: Scene, _camera: Camera, options: RenderOptions) {
      drawn.push(scene);
      samples.push(options.samples);
      asked.push(options);
      return Promise.resolve({ done: true, passes: 0, dispatches: 0, dropped: 0, cutoff: 0 });
    },
    guidesOn(_scene: Scene, _camera: Camera, options: RenderOptions, count?: number) {
      rays.push(count);
      wide.push(options.width);
      return Promise.resolve({ albedo: `albedo ${++guides}`, normal: `normal ${guides}` });
    },
    guidesIn(_scene: Scene, _camera: Camera, _options: RenderOptions, count?: number) {
      rays.push(count);
      const taken = { albedo: `albedo ${++guides}`, normal: `normal ${guides}` };
      return Promise.resolve({ more: () => Promise.resolve(true), guides: () => taken, drop: () => void dropped.push('guides in part') });
    },
    surfaces: () => Promise.resolve(`surfaces ${samples.length}`),
    light: () => 'light',
    show: (given: string) => void shown.push(given)
  };
  const history = {
    join(_light: string, _albedo: string, count: number, seen: string, most: number, share: number) {
      joins.push({ samples: count, seen, most, share });
      return 'joined';
    },
    counted: () => 'counted',
    shrink: (_width: number, _height: number, albedo: string, normal: string) => ({ albedo: `small ${albedo}`, normal: `small ${normal}` }),
    lift(from: { width: number; picture: string }, albedo: string, _normal: string, _most: number, _plain?: boolean, surfaces?: string) {
      lifts.push(`${from.width} wide to ${albedo}${surfaces ? ` with ${surfaces}` : ''}`);
      return `${from.picture}, lifted with ${albedo}`;
    },
    destroy: () => void (destroyed = true)
  };
  const denoise = ({ light, albedo }: { light: string; albedo: string }) => Promise.resolve(`${light}, denoised with ${albedo}`);
  // The smaller pictures of the frames that move: their joins are told from the picture's by their name
  const sized = (width: number) => ({ width, height: 1, history: { ...history, join: (...given: Parameters<typeof history.join>) => `small ${history.join(...given)}` } });
  const sizes = small === 'timed' || small === 'two' ? [sized(4), sized(2)] : [sized(4)];
  // (what the frames that move are shown as, where those that stand are smaller than the picture: of their size)
  const stands = sizes[standing ?? -1];
  const coarse = { sizes, ...(standing === undefined ? {} : { standing }), ...(stands ? { shown: { width: stands.width, height: 1, history: { ...history, lift: (...given: Parameters<typeof history.lift>) => `shown small: ${history.lift(...given)}` } } } : {}), ...(first === undefined ? {} : { first }), target: small === 'timed' ? 30 : undefined, now: () => clock.now };
  const made = liveWith(renderer, { ...picture, width: small === 'none' ? 1 : 8, height: 1 }, denoise, look, history, (buffer) => void dropped.push(buffer), 'live', small === 'none' ? undefined : coarse);
  return { made, samples, asked, drawn, rays, wide, joins, shown, dropped, lifts, clock, destroyed: () => destroyed };
}

describe('a live picture', () => {
  const elsewhere = { ...camera, position: [0, 0, 9] satisfies [number, number, number] };

  it('draws a frame seen otherwise with its own samples and random numbers and the cells that go on, and the frames that stand as a shot whose samples add up', async () => {
    const { made, samples, asked } = parts();
    expect(await made.frame(scene, camera)).toBe(2);
    expect(await made.frame(scene, camera)).toBe(2);
    expect(await made.frame(scene, camera)).toBe(4);
    expect(await made.frame(scene, elsewhere)).toBe(2);
    expect(samples).toEqual([2, 2, 4, 2]);
    expect(asked.map(({ frame, cache, panes }) => [frame, cache, panes])).toEqual([[1, 'live', 'both'], [0, undefined, undefined], [0, undefined, undefined], [2, 'live', 'both']]);
  });

  it('joins a frame seen otherwise by its surfaces, the first that stands with what that left, and the next with the same', async () => {
    const { made, joins } = parts();
    for (let k = 0; k < 3; k++) await made.frame(scene, camera);
    expect(joins.map((join) => join.seen)).toEqual(['surfaces 1', 'again', 'still']);
    expect(joins.every((join) => join.most === CARRIED_MOST)).toBe(true);
  });

  it('lets the frames before count in full while it moves, for less as the samples of one that stands add up, and for nothing from STILL_AT on', async () => {
    const { made, joins } = parts();
    for (let k = 0; k < STILL_AT / 2 + 2; k++) await made.frame(scene, camera);
    expect(joins[0]?.share).toBe(1);
    // (the square of the samples still missing: a quarter at half of STILL_AT)
    expect(joins[1]?.share).toBeCloseTo((1 - 2 / STILL_AT) ** 2);
    expect(joins[STILL_AT / 4]?.share).toBeCloseTo(1 / 4);
    expect(joins[STILL_AT / 2 - 1]?.share).toBeGreaterThan(0);
    expect(joins.slice(STILL_AT / 2).map((join) => join.share)).toEqual([0, 0]);
  });

  it('shows the joined picture denoised with the first surfaces of its frame: one ray for a frame that moves, a shot\'s for those that stand', async () => {
    const { made, shown, dropped, rays } = parts();
    await made.frame(scene, camera);
    await made.frame(scene, camera);
    await made.frame(scene, camera);
    await made.frame(scene, elsewhere);
    expect(shown).toEqual(['joined, denoised with albedo 1', 'joined, denoised with albedo 2', 'joined, denoised with albedo 2', 'joined, denoised with albedo 3']);
    expect(rays).toEqual([2, undefined, 2]);
    expect(dropped).toEqual(['albedo 1', 'normal 1', 'albedo 2', 'normal 2']);
  });

  it('joins a frame of a scene that has changed with the frames before, which then count for less, and holds nothing after it is closed', async () => {
    const { made, dropped, joins, destroyed } = parts();
    await made.frame(scene, camera);
    await made.frame({ ...scene, environment: [1, 2, 3] }, camera);
    expect(joins.map((join) => [join.seen, join.most])).toEqual([['surfaces 1', CARRIED_MOST], ['surfaces 2', CHANGING_MOST]]);
    made.close();
    expect(dropped).toEqual(['albedo 1', 'normal 1', 'albedo 2', 'normal 2']);
    expect(destroyed()).toBe(true);
  });

  it('takes a scene read anew that holds the same as the one before for that very one, and one with a thing or a colour changed for another', async () => {
    const colour = new MeshStandardMaterial();
    // (a mesh that is posed, and one that is not)
    const folded = new BoxGeometry();
    folded.morphAttributes.position = [folded.getAttribute('position').clone()];
    const [box, posed] = [new Mesh(new BoxGeometry(), colour), new Mesh(folded, colour)];
    posed.morphTargetInfluences = [0.5];
    const three = new ThreeScene().add(box, posed, new PointLight());
    for (const instances of [true, false])
      for (const small of ['none', 'one'] as const) {
        const { made, drawn, joins } = parts(small);
        const read = (): Promise<number> => made.frame(extractScene(three, [1, 1, 1], { instances }), camera);
        const had = [];
        for (let k = 0; k < 6; k++) had.push(await read());
        expect(had).toEqual(small === 'one' ? [0, 0, 2, 2, 4, 4] : [2, 2, 4, 6, 8, 10]);
        // (the renderer tells a scene by its object)
        expect(new Set(drawn).size).toBe(1);
        for (const change of [() => (box.position.x += 1), () => (posed.morphTargetInfluences = [box.position.x / 100]), () => (colour.roughness /= 2)]) {
          change();
          expect(await read()).toBe(small === 'one' ? 0 : 2);
          expect(joins.at(-1)?.most).toBe(CHANGING_MOST);
        }
        expect(new Set(drawn).size).toBe(4);
      }
  });

  it('draws a frame that moves as the smaller picture where there is one, lifted by the picture\'s own first surfaces, and the frames that stand as before', async () => {
    const { made, asked, shown, rays, joins, dropped } = parts('one');
    // (the first small frame has more samples: nothing is there to join it with)
    expect(await made.frame(scene, camera)).toBe(0);
    // Comes to stand, a thing a frame: the picture's samples (here in one part) and the join and the noise out in
    // turn, with the moving frame's first surfaces for four pictures, then the shot's first surfaces, and samples
    // and pictures in turn with those
    const stands = [];
    for (let k = 0; k < 11; k++) stands.push(await made.frame(scene, camera));
    expect(stands).toEqual([0, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10]);
    // Moves, and is ended before the fourth picture: the shot's first surfaces are not taken
    expect(await made.frame(scene, elsewhere)).toBe(0);
    expect(await finished(made, scene, elsewhere, 3)).toBe(4);
    expect(asked.map(({ width, samples, cache }) => [width, samples, cache])).toEqual([[4, 2 * STARTING, 'live'], [8, 2, undefined], [8, 4, undefined], [8, 6, undefined], [8, 8, undefined], [8, 10, undefined], [4, 2, 'live'], [8, 2, undefined], [8, 4, undefined]]);
    expect(shown).toEqual(['small joined, denoised with small albedo 1, lifted with albedo 1', ...Array.from({ length: 4 }, () => 'joined, denoised with albedo 1'), 'joined, denoised with albedo 2', 'small joined, denoised with small albedo 3, lifted with albedo 3', 'joined, denoised with albedo 3', 'joined, denoised with albedo 3']);
    expect(rays).toEqual([2, undefined, 2]);
    expect(joins.map((join) => join.seen)).toEqual(['surfaces 1', 'again', 'still', 'still', 'still', 'still', 'surfaces 7', 'again', 'still']);
    expect(dropped).toEqual(['albedo 1', 'normal 1', 'albedo 2', 'normal 2']);
  });

  it('draws the frames that stand as the smaller picture too where asked: the frame that moves shown at that size, those that stand lifted by the picture\'s own first surfaces, by one ray, then the shot\'s', async () => {
    const { made, asked, shown, joins, rays, wide } = parts('one', 0);
    const had = [];
    for (let k = 0; k < 12; k++) had.push(await made.frame(scene, camera));
    expect(had).toEqual([0, 0, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10]);
    expect(asked.map(({ width, samples }) => [width, samples])).toEqual([[4, 2 * STARTING], [4, 2], [4, 4], [4, 6], [4, 8], [4, 10]]);
    expect(shown).toEqual([
      'shown small: small joined, denoised with small albedo 1, lifted with albedo 1',
      ...Array.from({ length: 4 }, () => 'small joined, denoised with small albedo 2, lifted with albedo 2'),
      'small joined, denoised with small albedo 3, lifted with albedo 3'
    ]);
    expect(joins.map((join) => join.seen)).toEqual(['surfaces 1', 'again', 'still', 'still', 'still', 'still']);
    // (the moving frame's first surfaces at the size it is shown as, then the picture's own: by one ray, the picture
    // has more pixels than its light)
    expect(rays).toEqual([1, 1, undefined]);
    expect(wide).toEqual([4, 8]);
  });

  it('brings the last moving frame to the size the frames that stand are drawn at, where it moved at another, and moves at that other again', async () => {
    const { made, asked, lifts } = parts('timed', 0);
    const elsewhere = { ...camera, position: [0, 0, 9] satisfies [number, number, number] };
    // (without a time to keep, the frames that move stay at the first size: here the second, by standing at the first)
    const twice = parts('two', 1);
    await twice.made.frame(scene, camera);
    await twice.made.frame(scene, camera);
    await twice.made.frame(scene, camera);
    await twice.made.frame(scene, elsewhere);
    expect(twice.asked.map(({ width }) => width)).toEqual([4, 2, 4]);
    expect(twice.lifts.filter((lift) => lift.includes('with'))).toEqual(['4 wide to small albedo 1 with surfaces 1']);
    await made.frame(scene, camera);
    await made.frame(scene, camera);
    expect(asked.map(({ width }) => width)).toEqual([4, 4]);
    expect(lifts.filter((lift) => lift.includes('with'))).toEqual([]);
  });

  it('starts the frames that move at the size asked for, goes finer where that is in time, and does not take a pause for a slow frame', async () => {
    const { made, asked, clock } = parts('timed', undefined, 1);
    const views = Array.from({ length: 30 }, (_, k) => ({ ...camera, position: [0, 0, 9 + k] satisfies [number, number, number] }));
    // Frames of 10 ms at the smaller size: the larger one, which would take 20, after a while
    for (const view of views.slice(0, 12)) {
      await made.frame(scene, view);
      clock.now += 10;
    }
    expect(asked.map(({ width }) => width)).toEqual([...Array.from({ length: 8 }, () => 2), 4, 4, 4, 4]);
    // It stands for ten seconds, then moves on at 20 ms a frame: the larger size stays
    const stands = asked.length;
    for (let k = 0; k < 3; k++) await made.frame(scene, views[11] ?? camera);
    clock.now += 10_000;
    for (const view of views.slice(12)) {
      await made.frame(scene, view);
      clock.now += 20;
    }
    expect(asked.slice(stands).filter(({ cache }) => cache === 'live').map(({ width }) => width)).toEqual(Array.from({ length: 18 }, () => 4));
  });

  it('goes on to a smaller picture where the frames that move take longer than they may, from the last frame brought to it, and back where the larger one would be in time', async () => {
    const { made, asked, lifts, clock } = parts('timed');
    const views = Array.from({ length: 40 }, (_, k) => ({ ...camera, position: [0, 0, 9 + k] satisfies [number, number, number] }));
    // Frames of 60 ms: after a while the smaller picture, the last frame's light brought to it with that view's surfaces
    for (const view of views.slice(0, 12)) {
      await made.frame(scene, view);
      clock.now += 2 * FRAME_MS;
    }
    expect(asked.map(({ width }) => width)).toEqual([...Array.from({ length: 8 }, () => 4), 2, 2, 2, 2]);
    expect(lifts.filter((lift) => lift.includes('with'))).toEqual(['4 wide to small albedo 8 with surfaces 8']);
    // Frames of 10 ms: the larger picture again, which would take 20
    for (const view of views.slice(12)) {
      await made.frame(scene, view);
      clock.now += 10;
    }
    expect(asked.at(-1)?.width).toBe(4);
  });

  it('shows a picture that has stood long only every few samples', async () => {
    const { made, shown } = parts('one');
    const had = new Set<number>();
    for (let k = 0; k < 120; k++) had.add(await made.frame(scene, camera));
    // (two samples a render: a picture after each up to 32 samples, every 4 samples up to 64, then every 8)
    expect([...had].filter((samples) => samples >= 28 && samples <= 80)).toEqual([28, 30, 32, 36, 40, 44, 48, 52, 56, 60, 64, 72, 80]);
    // (one small frame; 33 frames for a picture after each of the first 16 renders and the shot's first surfaces;
    // 24 for 8 pictures, one every two renders, three frames each; then one every four renders, five frames each)
    expect(shown.length).toBe(1 + 16 + 8 + Math.floor((120 - 1 - 33 - 24) / 5));
  });

  it('draws frames asked for while one draws one at a time, and of those that wait only the newest, for all of them', async () => {
    const drawing: string[] = [];
    const ends: (() => void)[] = [];
    const frame = inTurn(async (view: string) => {
      drawing.push(view);
      await new Promise<void>((end) => ends.push(end));
      return `${view} drawn`;
    });
    const first = frame('a');
    await Promise.resolve();
    const [second, third] = [frame('b'), frame('c')];
    await Promise.resolve();
    // (the first draws alone; the two asked for meanwhile wait)
    expect(drawing).toEqual(['a']);
    ends[0]?.();
    expect(await first).toBe('a drawn');
    await Promise.resolve();
    expect(drawing).toEqual(['a', 'c']);
    const fourth = frame('d');
    ends[1]?.();
    expect(await Promise.all([second, third])).toEqual(['c drawn', 'c drawn']);
    await Promise.resolve();
    ends[2]?.();
    expect(await fourth).toBe('d drawn');
    // One that fails fails for those who asked for it, and the next is drawn all the same
    const failing = inTurn(async (fails: boolean) => {
      if (fails) throw new Error('lost');
      return 'drawn';
    });
    const [lost, after] = [failing(true), (await Promise.resolve(), failing(false))];
    await expect(lost).rejects.toThrow('lost');
    expect(await after).toBe('drawn');
  });

  it('takes a frame asked for while another is drawn without drawing both at once', async () => {
    const { made, asked } = parts();
    const all = await Promise.all([made.frame(scene, camera), made.frame(scene, { ...camera, fovY: 50 }), made.frame(scene, { ...camera, fovY: 60 })]);
    // (the three were asked for in one turn: the newest view is drawn, once, for all three)
    expect(all).toEqual([all[0], all[0], all[0]]);
    expect(asked.length).toBe(1);
  });
});
