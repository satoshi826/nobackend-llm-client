import { describe, expect, it, vi } from 'vitest';

vi.mock('virtual:carried', () => ({ default: { gltfTransform: '', view3d: '', pathtracer: '' } }));

const { teller } = await import('./view-3d.on-use');

describe('what the 3D view is told', () => {
  const play = { clip: 0, playing: false };

  it('is everything at first, then only what changed', () => {
    const tell = teller({});
    expect(Object.keys(tell({ play }))).toEqual(['sky', 'backdrop', 'look', 'play']);
    expect(tell({ play })).toEqual({});
    expect(Object.keys(tell({ play, direction: { azimuth: 0, elevation: 20 } }))).toEqual(['look']);
    expect(Object.keys(tell({ play, light: 'sky' }))).toEqual(['sky', 'backdrop', 'look']);
    expect(tell({ play: { clip: 1, playing: true }, light: 'sky' })).toEqual({ play: { clip: 1, playing: true } });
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
