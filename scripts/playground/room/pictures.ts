// The room's textures, painted by functions of u and v. All repeat, but for the print on the wall. The path tracer
// keeps every texture at the size of the largest, so they are few and none is over 1024 pixels wide.
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping, RGBAFormat, SRGBColorSpace } from 'three';
import { clamp, each, mix, noise, smooth, type Triple } from '../numbers.ts';

/** `paint` gives the colour at u, v as stored, 0 to 1; `numbers`: not a colour but values (a normal, a roughness) */
function picture(size: number, paint: (u: number, v: number) => Triple, numbers = false): DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const colour = paint((x + 0.5) / size, (y + 0.5) / size);
      const to = (y * size + x) * 4;
      for (let k = 0; k < 3; k++) data[to + k] = Math.round(clamp(colour[k] ?? 0) * 255);
      data[to + 3] = 255;
    }
  const texture = new DataTexture(data, size, size, RGBAFormat);
  texture.colorSpace = numbers ? NoColorSpace : SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 16;
  texture.needsUpdate = true;
  return texture;
}

/** The normals of a relief: `height` in the picture's own widths */
function relief(size: number, height: (u: number, v: number) => number): DataTexture {
  const step = 1 / size;
  return picture(
    size,
    (u, v) => {
      const [dx, dy] = [(height(u + step, v) - height(u - step, v)) / (2 * step), (height(u, v + step) - height(u, v - step)) / (2 * step)];
      const length = Math.hypot(dx, dy, 1);
      return [0.5 - dx / length / 2, 0.5 - dy / length / 2, 0.5 + 1 / length / 2];
    },
    true
  );
}

/** Wood, its grain along v: how dark each place is, 0 to 1. The long lines of the rings, and the fine pores in them */
function woodGrain(): (u: number, v: number) => { ring: number; pore: number; cloud: number } {
  const [bend, uneven, cloud, fine, pores, depth] = [noise(31, 3, 2), noise(35, 40, 2), noise(32, 9, 3), noise(33, 200, 5), noise(34, 300, 22), noise(36, 22, 3)];
  return (u, v) => {
    // Nearly straight, some rings wide and some narrow
    const drift = bend(u * 3, v * 2) * 0.05 + uneven(u * 40, v * 2) * 0.022;
    const rings = (u + drift) * 74;
    const across = rings - Math.floor(rings);
    // A ring darkens slowly and ends at once
    const ring = across ** 1.7 * (1 - smooth(0.82, 1, across)) * (0.3 + 1.1 * depth(u * 22, v * 3));
    return { ring: ring * 0.8 + fine(u * 200, v * 5) * 0.3, pore: smooth(0.62, 0.9, pores(u * 300, v * 22)) * (0.35 + 0.65 * ring), cloud: cloud(u * 9, v * 3) };
  };
}

export function pictures() {
  const grain = woodGrain();
  // Light: the woods' own colours multiply it
  const wood = picture(1024, (u, v) => {
    const { ring, pore, cloud } = grain(u, v);
    const tone = 1 - 0.34 * ring - 0.22 * pore + 0.2 * (cloud - 0.5);
    return [tone, tone * (1 - 0.055 * ring - 0.03 * pore), tone * (1 - 0.13 * ring - 0.06 * pore)];
  });
  const worn = noise(41, 9, 9);
  const scratched = noise(42, 220, 14);
  // Green: the roughness; the pores are matt, and where one walks the oil has gone
  const woodRough = picture(
    512,
    (u, v) => {
      const { ring, pore } = grain(u, v);
      const value = 0.66 + 0.1 * ring + 0.3 * pore + 0.22 * (worn(u * 9, v * 9) - 0.5) + 0.1 * (scratched(u * 220, v * 14) - 0.5);
      return [value, value, value];
    },
    true
  );

  // Linen: threads over and under, some thicker than others
  const threads = 32;
  const [thickA, thickB, slub] = [noise(51, threads, 8), noise(52, 8, threads), noise(53, 40, 40)];
  const weave = (u: number, v: number): number => {
    const [x, y] = [u * threads, v * threads];
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const [fx, fy] = [x - i - 0.5, y - j - 0.5];
    const over = (((i + j) % 2) + 2) % 2 === 0;
    const warp = Math.sqrt(Math.max(0, 0.25 - fx * fx)) * (0.7 + 0.6 * thickA(i + 0.5, v * 8)) * (over ? 1 : 0.5 + 0.9 * Math.abs(fy));
    const weft = Math.sqrt(Math.max(0, 0.25 - fy * fy)) * (0.7 + 0.6 * thickB(u * 8, j + 0.5)) * (over ? 0.5 + 0.9 * Math.abs(fx) : 1);
    return (Math.max(warp, weft) + 0.12 * slub(u * 40, v * 40)) / threads;
  };
  const linen = relief(512, (u, v) => weave(u, v) * 0.85);

  // Plaster put on by hand: broad strokes, a few fine lines
  const [broad, strokes, sand] = [noise(61, 5), noise(62, 14, 40), noise(63, 200)];
  const plaster = relief(512, (u, v) => 0.012 * broad(u * 5, v * 5) + 0.0016 * strokes(u * 14, v * 40) + 0.00022 * sand(u * 200, v * 200));

  // The rug, all of it in one picture: undyed wool with two bands at each end and a thin line round
  const [tuft, fleck] = [noise(71, 200, 200), noise(72, 60, 90)];
  const wool: Triple = [0.8, 0.75, 0.67];
  const ink: Triple = [0.2, 0.25, 0.31];
  const rust: Triple = [0.62, 0.32, 0.2];
  const rug = picture(1024, (u, v) => {
    const end = Math.min(u, 1 - u);
    const edge = Math.min(end * 1.45, v, 1 - v);
    const jitter = (fleck(u * 60, v * 90) - 0.5) * 0.004;
    const band = (from: number, to: number): number => smooth(from - 0.002, from + 0.002, end + jitter) * (1 - smooth(to - 0.002, to + 0.002, end + jitter));
    const zigzag = Math.abs((((v * 14) % 1) + 1) % 1 - 0.5) * 0.05;
    const dark = Math.max(band(0.075, 0.1), band(0.16 + zigzag, 0.175 + zigzag));
    const red = band(0.108, 0.116);
    const line = smooth(0.026, 0.028, edge) * (1 - smooth(0.033, 0.035, edge)) * 0.8;
    const light = 0.82 + 0.3 * tuft(u * 200, v * 200) * (0.8 + 0.2 * fleck(u * 60, v * 90));
    return each((k) => mix(mix(wool[k], ink[k], Math.max(dark, line)), rust[k], red) * light);
  });

  // A leaf, from its foot (v = 0) to its tip, the middle vein at u = 0.5
  const spots = noise(81, 24);
  const leaf = picture(512, (u, v) => {
    const side = Math.abs(u - 0.5) * 2;
    const middle = 1 - smooth(0, 0.045, side);
    const veins = (v * 11 - side * 2.6) % 1;
    const vein = (1 - smooth(0, 0.09, Math.min(Math.abs(veins), 1 - Math.abs(veins)))) * (1 - side) * 0.8;
    const pale = clamp(middle + vein * 0.55);
    const tone = 0.86 + 0.2 * (spots(u * 24, v * 24) - 0.5) - 0.14 * side;
    const green: Triple = [0.3 * tone, 0.5 * tone, 0.24 * tone];
    const light: Triple = [0.62, 0.72, 0.42];
    return each((k) => mix(green[k], light[k], pale * 0.75));
  });

  // The print: a low sun over two hills, flat as a woodcut
  const [paper, hill, far] = [noise(91, 180), noise(92, 5), noise(93, 7)];
  const print = picture(1024, (u, v) => {
    const grainy = 0.95 + 0.08 * paper(u * 180, v * 180);
    const margin = Math.min(u, 1 - u) < 0.09 || v < 0.13 || v > 0.93;
    let colour: Triple = [0.93, 0.9, 0.83];
    if (!margin) {
      colour = [0.87, 0.66, 0.42];
      if (Math.hypot((u - 0.62) * 0.78, v - 0.6) < 0.135) colour = [0.8, 0.27, 0.16];
      if (v < 0.5 + 0.16 * (far(u * 7 + 0.4, 0.5) - 0.5)) colour = [0.34, 0.45, 0.5];
      if (v < 0.36 + 0.24 * (hill(u * 5 + 1.2, 0.5) - 0.5)) colour = [0.13, 0.19, 0.26];
    }
    return each((k) => colour[k] * grainy);
  });

  // A paper lantern's glow, from its lower opening (v = 0) to its upper: ribs of bamboo, brighter near the lamp's height
  const fibre = noise(95, 90, 50);
  const lantern = picture(512, (u, v) => {
    const rib = (v * 26) % 1;
    const shade = 1 - 0.34 * (1 - smooth(0, 0.13, Math.min(rib, 1 - rib)));
    const tone = shade * (0.93 + 0.12 * (fibre(u * 90, v * 50) - 0.5)) * (0.86 + 0.14 * Math.sin(Math.PI * v));
    return [tone, tone * 0.985, tone * 0.96];
  });
  return { wood, woodRough, linen, plaster, rug, leaf, print, lantern };
}
