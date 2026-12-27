// The box's page.
import { clamp, type Triple } from '../numbers.ts';
import { element, type Page, startPage } from '../page.ts';
import type { Ground } from '../walk.ts';
import { createBox } from './index.ts';
import { around, BOX, type BoxState, first, LIGHT_NAMES, LIGHTS, type Name, NAMES, readBox, START, THING_NAMES } from './state.ts';

/** Through the lights one walks, round the things not */
const ground = ({ places }: BoxState): Ground => ({
  areas: [BOX],
  obstacles: THING_NAMES.map((name) => {
    const [x, y, z] = places[name];
    const [halfX, halfY, halfZ] = around(name);
    return { x, z, halfX, halfZ, high: y + halfY, low: y - halfY };
  }),
  most: BOX.high - 0.2
});

function move({ places }: BoxState, asked: string, [x, y, z]: Triple): Triple {
  const name = NAMES.find((known): known is Name => known === asked);
  if (!name) return [x, y, z];
  const [halfX, halfY, halfZ] = around(name);
  // (a hair from the walls: two faces in one place flicker)
  const gap = 0.004;
  return (places[name] = [clamp(x, BOX.left + halfX + gap, BOX.right - halfX - gap), clamp(y, halfY, BOX.high - halfY - gap), clamp(z, BOX.back + halfZ + gap, BOX.front - halfZ - gap)]);
}

function panel(page: Page<BoxState>) {
  const rows = LIGHT_NAMES.map((name) => {
    const [row, button, color, dimmer] = [document.createElement('div'), document.createElement('button'), document.createElement('input'), document.createElement('input')];
    const { label } = LIGHTS[name];
    row.className = 'row';
    button.textContent = label;
    button.addEventListener('click', () => {
      page.state.lights[name].on = !page.state.lights[name].on;
      button.blur();
      page.show();
    });
    Object.assign(color, { type: 'color', ariaLabel: `${label}の色` });
    color.addEventListener('input', () => {
      page.state.lights[name].color = color.value;
      page.show();
    });
    color.addEventListener('change', () => color.blur());
    Object.assign(dimmer, { type: 'range', min: '0', max: '1', step: '0.01', ariaLabel: `${label}の明るさ` });
    dimmer.addEventListener('input', () => {
      Object.assign(page.state.lights[name], { on: Number(dimmer.value) > 0, level: Number(dimmer.value) });
      page.show();
    });
    dimmer.addEventListener('change', () => dimmer.blur());
    row.append(button, color, dimmer);
    element('lamps', HTMLDivElement).append(row);
    return { name, button, color, dimmer };
  });
  page.press('back', () => Object.assign(page.state, first()));
  return {
    show() {
      for (const { name, button, color, dimmer } of rows) {
        const light = page.state.lights[name];
        button.setAttribute('aria-pressed', String(light.on));
        color.value = light.color;
        dimmer.value = String(light.level);
        dimmer.classList.toggle('off', !light.on);
      }
    }
  };
}

startPage({ start: START, read: readBox, create: createBox, ground, move, panel });
