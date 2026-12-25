// The page a scene is looked at on, through the renderers in turn. The state (state.ts) is all there is to see; keys,
// the mouse and the panel change it, and each frame the scene follows it and the chosen way draws it.
import { type Mesh, PerspectiveCamera, Raycaster, Sphere, Vector2, Vector3 } from 'three';
import { clamp, mix, radians, type Triple } from './numbers.ts';
import { type Effects, type View, type Way, WAYS } from './state.ts';
import { type Ground, step } from './walk.ts';
import { watchDevices } from './ways/devices.ts';
import type { Drawing, Has, MakeWorld, World } from './ways/way.ts';

const NAMES: Record<Way, string> = { three: 'three.js', tracer: 'パストレーサー' };
const EFFECTS: { name: keyof Effects; label: string }[] = [
  { name: 'bloom', label: 'ブルーム' },
  { name: 'lens', label: 'ピントぼけ' },
  { name: 'bounce', label: '間接光' },
  { name: 'occlusion', label: 'AO' },
  { name: 'contact', label: '接地の影' },
  { name: 'caustics', label: 'コースティクス' },
  { name: 'fine', label: '高解像度' }
];
/** The stops the exposure's slider spans: from what the page finds, and by itself */
const STOPS = { auto: [-4, 4], fixed: [-4, 10] } as const;

export const element = <T extends HTMLElement>(id: string, type: new () => T): T => {
  const found = document.getElementById(id);
  if (!(found instanceof type)) throw new Error(`No ${id} on the page`);
  return found;
};

/** What a scene's own part of the panel works with */
export interface Page<S> {
  state: S;
  readonly camera: PerspectiveCamera;
  /** What the last frame's light was multiplied by */
  exposed: number;
  press(id: string, change: () => void): HTMLButtonElement;
  slide(id: string, change: (value: string) => void): HTMLInputElement;
  /** Brings the panel to the state */
  show(): void;
}
export interface Playable<S extends View> {
  start: S;
  read(value: unknown): S;
  create: MakeWorld<S>;
  ground(state: S): Ground;
  /** Where one of the world's movers (by its name) goes when the hand wants it at a place */
  move(state: S, name: string, to: Triple): Triple;
  /** The scene's own part of the panel */
  panel(page: Page<S>): { show(): void; key?(code: string): void };
}

async function play<S extends View>(scene: Playable<S>): Promise<void> {
  const view = element('view', HTMLDivElement);
  const [says, speed, note, told] = [element('way', HTMLElement), element('speed', HTMLElement), element('note', HTMLElement), element('told', HTMLElement)];
  const asked = new URLSearchParams(location.search);
  const name = asked.get('state');
  const saved: unknown = name ? await (await fetch(`/saved/${name}.json`)).json() : scene.start;
  let state = structuredClone(scene.read(saved));
  const first = WAYS.find((way) => way === asked.get('way'));
  if (first) state.way = first;
  const wanted = state.size;
  document.body.toggleAttribute('data-bare', asked.get('bare') === '1');

  watchDevices();
  const camera = new PerspectiveCamera(state.camera.fov, 1, 0.03, 60);
  camera.rotation.order = 'YXZ';

  // ---- The panel
  let resized = 0;
  let has: Has = { bloom: 'switch', lens: 'switch', bounce: 'switch', occlusion: 'none', contact: 'none', caustics: 'none', fine: 'switch' };
  const page: Page<S> = {
    state,
    camera,
    exposed: 1,
    press(id, change) {
      const button = element(id, HTMLButtonElement);
      button.addEventListener('click', () => {
        change();
        button.blur();
        show();
      });
      return button;
    },
    slide(id, change) {
      const input = element(id, HTMLInputElement);
      input.addEventListener('input', () => {
        change(input.value);
        show();
      });
      input.addEventListener('change', () => input.blur());
      return input;
    },
    show: () => show()
  };
  const choices = WAYS.map((way, i) => {
    const button = document.createElement('button');
    button.textContent = `${i + 1}　${NAMES[way]}`;
    button.addEventListener('click', () => {
      state.way = way;
      button.blur();
      show();
    });
    element('ways', HTMLDivElement).append(button);
    return button;
  });
  const effects = EFFECTS.map(({ name: effect, label }) => {
    const button = document.createElement('button');
    button.addEventListener('click', () => {
      state.effects[effect] = !state.effects[effect];
      if (effect === 'fine') resized++;
      button.blur();
      show();
    });
    element('effects', HTMLDivElement).append(button);
    return { effect, label, button };
  });
  const auto = page.press('auto', () => (state.exposure = { auto: true, ev: 0 }));
  // From where the page had it, so that the picture stays as it is
  const fixed = page.press('fixed', () => (state.exposure = { auto: false, ev: Math.log2(page.exposed) }));
  const stops = page.slide('stops', (value) => (state.exposure.ev = Number(value)));
  const own = scene.panel(page);

  function show(): void {
    choices.forEach((button, i) => button.setAttribute('aria-pressed', String(WAYS[i] === state.way)));
    for (const { effect, label, button } of effects) {
      const how = has[effect];
      button.disabled = how !== 'switch';
      button.textContent = how === 'none' ? `${label}　なし` : how === 'always' ? `${label}　常時` : label;
      button.setAttribute('aria-pressed', String(how === 'always' || (how === 'switch' && state.effects[effect])));
    }
    const { auto: byItself, ev } = state.exposure;
    auto.setAttribute('aria-pressed', String(byItself));
    fixed.setAttribute('aria-pressed', String(!byItself));
    const [least, most] = byItself ? STOPS.auto : STOPS.fixed;
    Object.assign(stops, { min: String(least), max: String(most) });
    stops.value = String(ev);
    element('ev', HTMLElement).textContent = `${ev < 0 ? '−' : '+'}${Math.abs(ev).toFixed(1)} EV`;
    own.show();
  }
  show();

  // ---- Looking, walking, moving things
  let world: World<S> | undefined;
  const keys = new Set<string>();
  addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const way = WAYS[Number(event.key) - 1];
    if (way) state.way = way;
    else if (event.code === 'KeyH') document.body.toggleAttribute('data-bare');
    else {
      keys.add(event.code);
      own.key?.(event.code);
    }
    show();
  });
  addEventListener('keyup', (event) => keys.delete(event.code));
  addEventListener('blur', () => keys.clear());
  const [caster, pointer, ahead] = [new Raycaster(), new Vector2(), new Vector3()];
  /** What can be moved under the pointer; a small thing is taken from a little beside it too */
  const under = (event: PointerEvent): Mesh | undefined => {
    const { left, top, width, height } = view.getBoundingClientRect();
    pointer.set(((event.clientX - left) / width) * 2 - 1, 1 - ((event.clientY - top) / height) * 2);
    caster.setFromCamera(pointer, camera);
    let best: { mover: Mesh; far: number } | undefined;
    for (const mover of world?.movers ?? []) {
      mover.geometry.computeBoundingSphere();
      const radius = mover.geometry.boundingSphere?.radius ?? 0;
      const at = new Vector3().setFromMatrixPosition(mover.matrixWorld);
      const far = radius < 0.16 ? caster.ray.intersectSphere(new Sphere(at, radius * 1.35), new Vector3())?.distanceTo(camera.position) : caster.intersectObject(mover, false)[0]?.distance;
      if (far !== undefined && far < (best?.far ?? Infinity)) best = { mover, far };
    }
    return best?.mover;
  };
  /** The thing held; `up`: whether the hand going up takes it away (what is seen from above) or nearer */
  let held: { name: string; at: Vector3; up: 1 | -1 } | null = null;
  let looking = false;
  const moveBy = (x: number, y: number, z: number): void => {
    if (held) held.at.set(...scene.move(state, held.name, [held.at.x + x, held.at.y + y, held.at.z + z]));
  };
  view.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    view.setPointerCapture(event.pointerId);
    const mover = under(event);
    if (mover) {
      const at = new Vector3().setFromMatrixPosition(mover.matrixWorld);
      held = { name: mover.name, at, up: at.y > camera.position.y + 0.2 ? -1 : 1 };
    } else looking = true;
    view.toggleAttribute('data-held', true);
  });
  view.addEventListener('pointermove', (event) => {
    if (looking) {
      // What is under the hand goes with it
      const degrees = state.camera.fov / view.clientHeight;
      state.camera.yaw += event.movementX * degrees;
      state.camera.pitch = clamp(state.camera.pitch + event.movementY * degrees, -85, 85);
    } else if (held) {
      const from = held.at.clone().sub(camera.position);
      const pixel = (2 * Math.tan(radians(state.camera.fov) / 2) * Math.max(0.3, from.dot(camera.getWorldDirection(ahead)))) / view.clientHeight;
      const [right, down] = [event.movementX * pixel, event.movementY * pixel];
      const yaw = radians(state.camera.yaw);
      // Over the floor, as far as the pointer goes there; seen flat, a floor would run away under it
      const on = event.shiftKey ? 0 : (-down * held.up) / Math.max(0.4, Math.abs(from.y) / from.length());
      moveBy(right * Math.cos(yaw) - on * Math.sin(yaw), event.shiftKey ? -down : 0, -right * Math.sin(yaw) - on * Math.cos(yaw));
    } else view.dataset.over = under(event) ? 'thing' : '';
  });
  const letGo = (): void => {
    [held, looking] = [null, false];
    view.removeAttribute('data-held');
  };
  view.addEventListener('pointerup', letGo);
  view.addEventListener('pointercancel', letGo);
  view.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      if (held) moveBy(0, -event.deltaY * 0.0015, 0);
      else state.camera.fov = clamp(state.camera.fov * Math.exp(event.deltaY * 0.0008), 18, 75);
    },
    { passive: false }
  );
  /** How fast one walks now, in metres a second: to the right, up, and ahead */
  const pace: Triple = [0, 0, 0];
  const live = (seconds: number): void => {
    const pressed = (...codes: string[]): number => (codes.some((code) => keys.has(code)) ? 1 : 0);
    const quick = pressed('ShiftLeft', 'ShiftRight') ? 2.4 : 1.15;
    const aim: Triple = [(pressed('KeyD') - pressed('KeyA')) * quick, (pressed('KeyE', 'ArrowUp') - pressed('KeyQ', 'ArrowDown')) * quick * 0.6, (pressed('KeyW') - pressed('KeyS')) * quick];
    const slip = Math.exp(-seconds * 9);
    aim.forEach((to, k) => (pace[k] = Math.abs((pace[k] ?? 0) - to) < 0.004 ? to : mix(to, pace[k] ?? 0, slip)));
    const yaw = radians(state.camera.yaw);
    const [right, up, on] = pace;
    if (right !== 0 || up !== 0 || on !== 0) state.camera.position = step(scene.ground(state), state.camera.position, [(right * Math.cos(yaw) - on * Math.sin(yaw)) * seconds, up * seconds, (-right * Math.sin(yaw) - on * Math.cos(yaw)) * seconds]);
    camera.position.set(...state.camera.position);
    camera.rotation.set(radians(state.camera.pitch), yaw, 0);
    camera.fov = state.camera.fov;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
  };

  /** How far what is in the picture's middle lies; looked up again only where something has moved */
  let [focus, focused, focusedAt] = [3, '', 0];
  const focusOn = (): void => {
    if (!world) return;
    const now = JSON.stringify([camera.matrixWorld.elements, world.versions.places]);
    if (now === focused || performance.now() - focusedAt < 120) return;
    caster.setFromCamera(new Vector2(0, 0), camera);
    focus = clamp(caster.intersectObjects(world.scene.children, true)[0]?.distance ?? 20, 0.2, 30);
    [focused, focusedAt] = [now, performance.now()];
  };

  // ---- Drawing
  const makers: Record<Way, () => Promise<Drawing<S>>> = {
    three: async () => (await import('./ways/three.ts')).drawWithThree(scene.create),
    tracer: async () => (await import('./ways/tracer.ts')).drawWithTracer(scene.create)
  };
  const drawings = new Map<Way, Drawing<S>>();
  const make = async (way: Way): Promise<Drawing<S>> => {
    const known = drawings.get(way);
    if (known) return known;
    says.textContent = NAMES[way];
    speed.textContent = '準備中';
    // (making a room holds the page for a second: what the corner says is to be seen first)
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
    const made = await makers[way]();
    drawings.set(way, made);
    if (!made.canvas.isConnected) view.append(made.canvas);
    return made;
  };
  addEventListener('resize', () => resized++);
  const sizes = new Map<Way, number>();
  const times: { at: number; ms: number }[] = [];
  let shown: Way | undefined;
  let frames = 0;
  let snap: ((canvas: HTMLCanvasElement) => void) | undefined;

  /** Draws a frame. False: what is on the screen is as it was, and there is more to do for the next picture */
  const frame = async (seconds: number): Promise<boolean> => {
    live(seconds);
    const { way } = state;
    const drawing = await make(way);
    const [width, height] = wanted ? [wanted.width / devicePixelRatio, wanted.height / devicePixelRatio] : [innerWidth, innerHeight];
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    world = drawing.world;
    world.follow(state);
    if (state.effects.lens) focusOn();
    if (sizes.get(way) !== resized) drawing.resize(width, height, state.effects.fine);
    sizes.set(way, resized);
    page.exposed = world.exposure(state);
    const began = performance.now();
    const taken = snap;
    snap = undefined;
    const drew = await drawing.draw({ camera, exposure: page.exposed, effects: state.effects, focus, ...(taken ? { drawn: taken } : {}) });
    const now = performance.now();
    if (shown !== way) {
      // The old picture stays until the new one is there
      for (const [, { canvas }] of drawings) canvas.hidden = canvas !== drawing.canvas;
      shown = way;
      has = drawing.has;
      show();
      times.length = 0;
      frames = 0;
    }
    if (drew) {
      times.push({ at: now, ms: now - began });
      frames++;
    }
    while ((times[0]?.at ?? now) < now - 1000) times.shift();
    says.textContent = NAMES[way];
    if (drew && times.length > 1) speed.textContent = `${(times.reduce((sum, { ms }) => sum + ms, 0) / times.length).toFixed(1)} ms　毎秒 ${Math.round(((times.length - 1) * 1000) / (now - (times[0]?.at ?? 0)))} 枚`;
    note.textContent = [`${drawing.canvas.width} × ${drawing.canvas.height}`, drawing.note()].filter(Boolean).join('　');
    return drew !== 'working';
  };

  // ---- Saving
  const save = async (as?: string): Promise<string> => {
    const picture = await new Promise<HTMLCanvasElement>((resolve) => {
      snap = (canvas) => {
        const copy = document.createElement('canvas');
        [copy.width, copy.height] = [canvas.width, canvas.height];
        copy.getContext('2d')?.drawImage(canvas, 0, 0);
        resolve(copy);
      };
    });
    const stamp = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace('T', '-').replaceAll(':', '');
    const file = as ?? `${stamp}-${state.way}`;
    const png = await new Promise<Blob | null>((resolve) => picture.toBlob(resolve, 'image/png'));
    const body = JSON.stringify({ ...state, size: { width: picture.width, height: picture.height } }, null, 2);
    for (const [kind, data] of [['png', png], ['json', body]] satisfies [string, Blob | string | null][]) {
      const answer = await fetch(`/saved/${file}.${kind}`, { method: 'POST', body: data });
      if (!answer.ok) throw new Error(`The server answered ${answer.status}`);
    }
    return file;
  };
  page.press('save', () => {
    save().then(
      (file) => (told.textContent = `保存しました：tmp/playground/${file}.png`),
      (error: unknown) => (told.textContent = `保存できませんでした。${String(error)}`)
    );
  });

  // For driving the page from outside (shot.ts)
  Object.assign(window, {
    playground: {
      get state() {
        return structuredClone(state);
      },
      get world() {
        return world;
      },
      set: (value: unknown): void => {
        page.state = state = scene.read({ ...state, ...(typeof value === 'object' ? value : {}) });
        show();
      },
      /** The frames the way shown has drawn since it was chosen, the milliseconds of the last second's, and what the corner says */
      get now() {
        return { way: shown, frames, times: times.map(({ ms }) => ms), note: note.textContent };
      },
      save
    }
  });

  let last = performance.now();
  let fresh = true;
  for (;;) {
    // The screen's next frame is waited for only where there is a picture for it: keys and the mouse get their turn either way
    const now = fresh ? await new Promise<number>(requestAnimationFrame) : await new Promise<number>((resolve) => setTimeout(() => resolve(performance.now())));
    fresh = await frame(clamp((now - last) / 1000, 0, 0.1));
    last = now;
  }
}

export function startPage<S extends View>(scene: Playable<S>): void {
  play(scene).catch((error: unknown) => {
    console.error(error);
    element('way', HTMLElement).textContent = '表示できません';
    element('speed', HTMLElement).textContent = String(error);
  });
}
