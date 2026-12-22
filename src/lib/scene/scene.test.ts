import { describe, expect, it } from 'vitest';
import { cancel, commit, record, redo, replace, startHistory, undo } from './history';
import { DEFAULT_SUN, EMPTY_SCENE, PLAIN_OBJECT, lensRadius, reachable, sunDirection, withoutObject, type MaterialValues, type SceneObject } from './model';
import { applyPreset, MATERIAL_DEFAULTS, presetOf, PRESETS } from './presets';
import { added, NOTHING, only, toggled, within } from './selection';
import { skyPicture } from './sky';
import { toneMap } from './tone';

const object = (parent: string | null, children: string[] = []): SceneObject => ({ ...PLAIN_OBJECT, name: 'x', parent, children, translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], materials: [], mesh: true });

describe('the scene model', () => {
  it('has in it only what its roots reach, and keeps a deleted object for undo', () => {
    const state = { ...EMPTY_SCENE, objects: { 'a/n0': object(null, ['a/n1']), 'a/n1': object('a/n0'), 'a/n2': object(null) }, roots: ['a/n0', 'a/n2'] };
    expect(reachable(state)).toEqual(['a/n0', 'a/n1', 'a/n2']);
    const without = withoutObject(state, 'a/n1');
    expect(reachable(without)).toEqual(['a/n0', 'a/n2']);
    expect(without.objects['a/n1']).toBeDefined();
    expect(reachable(withoutObject(state, 'a/n0'))).toEqual(['a/n2']);
  });

  it('opens a full-frame lens by its f-number: 50 mm at f/2 is 12.5 mm across the radius', () => {
    const fovY = (2 * Math.atan(12 / 50) * 180) / Math.PI;
    expect(lensRadius({ fovY, fStop: 2 })).toBeCloseTo(0.0125, 6);
    expect(lensRadius({ fovY, fStop: 0 })).toBe(0);
  });
});

describe('the sky', () => {
  it('holds the sun\'s light whatever the size of its disc, where sunDirection points', () => {
    for (const angularDiameter of [0.05, 0.53, 5]) {
      const sun = { ...DEFAULT_SUN, azimuth: 60, elevation: 30, angularDiameter, intensity: 10, color: [1, 1, 1] as const };
      const dark = skyPicture({ type: 'sky', intensity: 0 }, sun, 512);
      const { width, height, data } = dark;
      let power = 0;
      const toward: [number, number, number] = [0, 0, 0];
      for (let y = 0; y < height; y++) {
        const lat0 = Math.PI * (y / height - 0.5);
        const lat1 = Math.PI * ((y + 1) / height - 0.5);
        const solid = ((2 * Math.PI) / width) * (Math.sin(lat1) - Math.sin(lat0));
        for (let x = 0; x < width; x++) {
          const l = data[(y * width + x) * 4] ?? 0;
          if (l === 0) continue;
          power += l * solid;
          const phi = 2 * Math.PI * ((x + 0.5) / width - 0.5);
          const lat = Math.PI * ((y + 0.5) / height - 0.5);
          toward[0] += l * Math.cos(lat) * Math.cos(phi);
          toward[1] += l * Math.sin(lat);
          toward[2] += l * Math.cos(lat) * Math.sin(phi);
        }
      }
      expect(power).toBeCloseTo(10, 5);
      const n = Math.hypot(...toward);
      const d = sunDirection(sun);
      expect((toward[0] ?? 0) / n).toBeCloseTo(d[0], 1);
      expect((toward[1] ?? 0) / n).toBeCloseTo(d[1], 1);
      expect((toward[2] ?? 0) / n).toBeCloseTo(d[2], 1);
    }
  });

  it('is brighter above than below, with the bottom row first', () => {
    const { data, width, height } = skyPicture({ type: 'studio', intensity: 1 }, null, 64);
    expect(data[(height - 1) * width * 4] ?? 0).toBeGreaterThan(data[0] ?? 0);
  });
});

describe('tone mapping', () => {
  it('keeps black black and white within bytes, and exposure brightens', () => {
    for (const mapping of ['neutral', 'agx', 'aces'] as const) {
      const out = toneMap(new Float32Array([0, 0, 0, 1, 100, 100, 100, 1, 0.18, 0.18, 0.18, 1]), 0, mapping);
      expect(out[0]).toBeLessThan(8);
      expect(out[4]).toBeGreaterThan(240);
      expect(out[3]).toBe(255);
      const brighter = toneMap(new Float32Array([0.18, 0.18, 0.18, 1]), 1, mapping);
      expect(brighter[0]).toBeGreaterThan(out[8] ?? 0);
    }
  });
});

describe('presets', () => {
  const plain: MaterialValues = { ...MATERIAL_DEFAULTS, name: 'Bottle', baseColor: [0.2, 0.5, 0.3] };
  it('keep the name, and the colour unless they have their own', () => {
    expect(applyPreset(plain, 'glass')).toMatchObject({ name: 'Bottle', transmission: 1, metallic: 0 });
    expect(applyPreset(plain, 'plastic').baseColor).toEqual([0.2, 0.5, 0.3]);
    expect(applyPreset(plain, 'gold').baseColor).not.toEqual([0.2, 0.5, 0.3]);
  });
  it('are found again on a material that has their look, also through 32-bit floats', () => {
    const gold = applyPreset(plain, 'gold');
    expect(presetOf(gold)).toBe('gold');
    expect(presetOf({ ...gold, roughness: Math.fround(gold.roughness) })).toBe('gold');
    expect(presetOf(plain)).toBeUndefined();
  });
  it.each(PRESETS)('%s looks like no other preset', (preset) => {
    expect(presetOf(applyPreset(plain, preset))).toBe(preset);
  });
});

describe('history', () => {
  it('makes one step of edits with one key, until committed', () => {
    let h = startHistory(0);
    h = record(h, 1, 'drag');
    h = record(h, 2, 'drag');
    h = commit(h);
    h = record(h, 3, 'drag');
    expect(undo(h).present).toBe(2);
    expect(undo(undo(h)).present).toBe(0);
    expect(redo(undo(h)).present).toBe(3);
  });
  it('lets a new edit drop what could be redone, and takes no step for an edit that changes nothing', () => {
    let h = record(record(startHistory(0), 1), 2);
    h = record(undo(h), 5);
    expect(h.future).toEqual([]);
    expect(record(h, h.present)).toBe(h);
    expect(undo(undo(h)).present).toBe(0);
    expect(undo(startHistory(0))).toEqual(startHistory(0));
  });
  it('cancels the edit under way as if it had not begun, what could be redone included', () => {
    const before = undo(record(record(startHistory(0), 1), 2));
    const dragging = record(record(before, 7, 'drag'), 8, 'drag');
    expect(cancel(dragging)).toBe(before);
    expect(cancel(commit(dragging))).toEqual(commit(dragging));
    // Another edit ends the one under way: cancel takes back only the new one
    const other = record(dragging, 9, 'other');
    expect(cancel(other).present).toBe(8);
  });
  it('changes the present without a step, so undo goes back past it', () => {
    const h = replace(record(startHistory('a'), 'b'), 'b*');
    expect(h.past).toEqual(['a']);
    expect(undo(h).present).toBe('a');
    expect(redo(undo(h)).present).toBe('b*');
  });
});

describe('selection', () => {
  it('toggles an object in and out, the active one moving to the last left', () => {
    const s = toggled(toggled(only('a'), 'b'), 'c');
    expect(s).toEqual({ ids: ['a', 'b', 'c'], active: 'c' });
    expect(toggled(s, 'c')).toEqual({ ids: ['a', 'b'], active: 'b' });
    expect(toggled(s, 'a')).toEqual({ ids: ['b', 'c'], active: 'c' });
    expect(toggled(only('a'), 'a')).toEqual(NOTHING);
  });
  it('adds objects keeping the active one, and keeps only those still there', () => {
    expect(added(only('a'), ['b', 'a', 'c'])).toEqual({ ids: ['a', 'b', 'c'], active: 'a' });
    expect(added(NOTHING, ['b', 'c'])).toEqual({ ids: ['b', 'c'], active: 'b' });
    const s = added(only('a'), ['b']);
    expect(within(s, (id) => id !== 'a')).toEqual({ ids: ['b'], active: 'b' });
    expect(within(s, () => true)).toBe(s);
    expect(only(null)).toBe(NOTHING);
  });
});
