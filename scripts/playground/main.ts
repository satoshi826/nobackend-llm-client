// The dusk room's page.
import { Vector3 } from 'three';
import { clamp, mix, type Triple } from './numbers.ts';
import { element, type Page, startPage } from './page.ts';
import { BALL_RADIUS, createRoom } from './room/index.ts';
import { AREAS, OBSTACLES } from './room/things.ts';
import { type Lamp, LAMPS, readState, START, type State, TIMES } from './state.ts';
import { inside } from './walk.ts';

const LAMP_NAMES: Record<Lamp, string> = { ceiling: '天井', lamp: 'スタンド', cove: '天井の縁', sofa: 'ソファの裏', shelf: '棚の下', passage: '奥の通路' };
/** What the sun's pad spans, in degrees */
const PAD = { azimuth: 78, low: -12, high: 56 };
const BALL_MOST = 4;
const GROUND = { areas: AREAS, obstacles: OBSTACLES, most: 2.36 };

function panel(page: Page<State>) {
  const moveBall = (to: Triple): void => void (page.state.ball.position = inside(AREAS, to, BALL_RADIUS));
  /** The time of day not shown, as it was left */
  let other: Pick<State, 'sun' | 'lights'> = structuredClone(page.state.sun.height < 0 ? TIMES.evening : TIMES.night);
  const isNight = (): boolean => page.state.sun.height < 0;
  const turnTo = (night: boolean): void => {
    if (night === isNight()) return;
    const { sun, lights } = page.state;
    // (the sun can have been moved over the horizon since)
    const next = night === other.sun.height < 0 ? other : structuredClone(night ? TIMES.night : TIMES.evening);
    other = { sun, lights };
    Object.assign(page.state, next);
  };
  const evening = page.press('evening', () => turnTo(false));
  const night = page.press('night', () => turnTo(true));
  const lamps = LAMPS.map((lamp) => {
    const [row, button, dimmer] = [document.createElement('div'), document.createElement('button'), document.createElement('input')];
    row.className = 'row';
    button.textContent = LAMP_NAMES[lamp];
    button.addEventListener('click', () => {
      page.state.lights[lamp].on = !page.state.lights[lamp].on;
      button.blur();
      page.show();
    });
    Object.assign(dimmer, { type: 'range', min: '0', max: '1', step: '0.01', ariaLabel: `${LAMP_NAMES[lamp]}の明るさ` });
    dimmer.addEventListener('input', () => {
      page.state.lights[lamp] = { on: Number(dimmer.value) > 0, level: Number(dimmer.value) };
      page.show();
    });
    dimmer.addEventListener('change', () => dimmer.blur());
    row.append(button, dimmer);
    element('lamps', HTMLDivElement).append(row);
    return { lamp, button, dimmer };
  });
  const color = page.slide('color', (value) => (page.state.ball.color = value));
  // (finer steps where it is dark)
  const power = page.slide('power', (value) => (page.state.ball.power = (Number(value) / 2) ** 2 * BALL_MOST));
  const ahead = new Vector3();
  page.press('fetch', () => {
    const { position } = page.camera;
    page.camera.getWorldDirection(ahead);
    moveBall([position.x + ahead.x * 0.9, position.y + ahead.y * 0.9 - 0.12, position.z + ahead.z * 0.9]);
  });
  const sky = element('sky', HTMLDivElement);
  const disc = sky.querySelector('i');
  const place = (event: PointerEvent): void => {
    if (!sky.hasPointerCapture(event.pointerId)) return;
    const { left, top, width, height } = sky.getBoundingClientRect();
    // To the left in the pad is to the left as one looks out of the window
    page.state.sun = { azimuth: Math.round(mix(PAD.azimuth, -PAD.azimuth, clamp((event.clientX - left) / width)) * 2) / 2, height: Math.round(mix(PAD.high, PAD.low, clamp((event.clientY - top) / height)) * 4) / 4 };
    page.show();
  };
  sky.addEventListener('pointerdown', (event) => {
    sky.setPointerCapture(event.pointerId);
    place(event);
  });
  sky.addEventListener('pointermove', place);

  return {
    show() {
      evening.setAttribute('aria-pressed', String(!isNight()));
      night.setAttribute('aria-pressed', String(isNight()));
      for (const { lamp, button, dimmer } of lamps) {
        const { on, level } = page.state.lights[lamp];
        button.setAttribute('aria-pressed', String(on));
        dimmer.value = String(level);
        dimmer.classList.toggle('off', !on);
      }
      color.value = page.state.ball.color;
      power.value = String(Math.sqrt(page.state.ball.power / BALL_MOST) * 2);
      element('sun', HTMLElement).textContent = page.state.sun.height < 0 ? '沈んでいる' : `高さ ${Math.round(page.state.sun.height)}°`;
      if (disc) {
        disc.style.left = `${((PAD.azimuth - page.state.sun.azimuth) / PAD.azimuth / 2) * 100}%`;
        disc.style.top = `${((PAD.high - page.state.sun.height) / (PAD.high - PAD.low)) * 100}%`;
      }
    },
    key(code: string) {
      if (code === 'KeyN') turnTo(!isNight());
    }
  };
}

startPage({
  start: START,
  read: readState,
  create: createRoom,
  ground: () => GROUND,
  move: (state, _, to) => (state.ball.position = inside(AREAS, to, BALL_RADIUS)),
  panel
});
