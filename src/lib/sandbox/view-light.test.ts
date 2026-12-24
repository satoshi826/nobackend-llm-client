import { describe, expect, it, vi } from 'vitest';

vi.mock('virtual:carried', () => ({ default: { gltfTransform: '', view3d: '', pathtracer: '' } }));

const { parseViewSaid, teller } = await import('./view-3d.on-use');

describe('what the 3D view is told', () => {
  const play = { clip: 0, playing: false, time: 0, since: 0 };

  it('is everything at first, then only what changed', () => {
    const tell = teller({});
    expect(Object.keys(tell({ play }))).toEqual(['sky', 'backdrop', 'look', 'play']);
    expect(tell({ play })).toEqual({});
    expect(Object.keys(tell({ play, direction: { azimuth: 0, elevation: 20 } }))).toEqual(['look']);
    expect(Object.keys(tell({ play, light: 'sky' }))).toEqual(['sky', 'backdrop', 'look']);
    expect(tell({ play: { ...play, clip: 1, playing: true }, light: 'sky' })).toEqual({ play: { ...play, clip: 1, playing: true } });
  });

  it('is a small sky while the light is turned, and the whole one once it rests', () => {
    const tell = teller({});
    const turned = { play, light: 'sky' as const, direction: { azimuth: 0, elevation: 20 } };
    tell({ play, light: 'sky' });
    expect(tell(turned, true)).toMatchObject({ sky: { width: 256 }, look: { ground: true } });
    const rested = tell(turned);
    expect(rested).toMatchObject({ sky: { width: 1024 } });
    expect(Object.keys(rested)).toEqual(['sky', 'backdrop']);
  });

  it('is a view again each time it is pressed', () => {
    const tell = teller({});
    const side = { name: 'top' as const };
    tell({ play });
    expect(tell({ play, side })).toEqual({ side });
    expect(tell({ play, side })).toEqual({});
    expect(tell({ play, side: { name: 'top' } })).toEqual({ side });
  });
});

describe('what the 3D view says', () => {
  it('is read, and nothing else is taken for it', () => {
    const numbers = { triangles: 12, vertices: 24, materials: 1 };
    expect(parseViewSaid({ type: 'shown', size: [1, 2, 3], ...numbers, lengths: [1.5, 'x'] })).toEqual({ type: 'shown', facts: { size: [1, 2, 3], ...numbers, lengths: [1.5] } });
    expect(parseViewSaid({ type: 'shown', size: [1, null, 3], ...numbers })).toBeUndefined();
    expect(parseViewSaid({ type: 'turned', more: 1 })).toEqual({ type: 'turned' });
    expect(parseViewSaid({ type: 'picture', picture: 'x' })).toEqual({ type: 'picture', picture: null });
    expect(parseViewSaid({ type: 'pointed', node: 3 })).toEqual({ type: 'pointed', node: 3 });
    expect(parseViewSaid({ type: 'pointed', node: 'x' })).toEqual({ type: 'pointed', node: null });
    expect(parseViewSaid({ type: 'compared', ok: true })).toEqual({ type: 'compared', ok: true });
    expect(parseViewSaid({ type: 'compared' })).toEqual({ type: 'compared', ok: false });
    expect(parseViewSaid({ type: 'other' })).toBeUndefined();
    expect(parseViewSaid('failed')).toBeUndefined();
  });
});
