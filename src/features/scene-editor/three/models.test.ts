import { describe, expect, it } from 'vitest';
import { extractScene } from '../../../lib/pathtracer';
import { applyPreset, type Preset } from '../../../lib/scene/presets';
import { EditorStore } from '../store';

/** The material the path tracer takes from the editor's graph for a sphere with a preset's look */
async function rendered(preset: Preset) {
  const store = new EditorStore();
  await store.addShape('sphere');
  store.update((s) => ({ ...s, materials: Object.fromEntries(Object.entries(s.materials).map(([id, m]) => [id, applyPreset(m, preset)])) }));
  store.models.sync(store.state);
  const material = extractScene(store.models.root, [1, 1, 1]).materials[0];
  if (!material) throw new Error('no material');
  return material;
}

describe('Models', () => {
  it('hands the path tracer the grain of brushed metal and a thin film', async () => {
    expect(await rendered('brushed')).toMatchObject({ anisotropy: 0.8, anisotropyRotation: 0 });
    expect(await rendered('iridescent')).toMatchObject({ iridescence: 1, iridescenceIor: 1.6, iridescenceThickness: 550 });
    expect((await rendered('rubber')).specular).toBeCloseTo(0.3, 5);
  });

  it('hands the path tracer what three.js has no field for: light through wax, and scattering in a solid', async () => {
    const wax = await rendered('wax');
    expect(wax.diffuseTransmission).toBeCloseTo(0.6, 5);
    expect(wax.diffuseTransmissionColor).toEqual([1, 0.7, 0.4]);
    expect(wax.scatterColor).toBeUndefined();
    const jade = await rendered('jade');
    expect(jade).toMatchObject({ transmission: 1, thinWalled: false, scatterColor: [0.2, 0.65, 0.32] });
    expect(jade.attenuationDistance).toBeCloseTo(0.3, 5);
  });
});
