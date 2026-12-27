// Values read from an image: Image Texture, Image Info, and the image a node holds
import { at, f32 } from '../../math';
import { floatsOf } from '../../image-file';
import { Image, unsupported } from '../../scene';
import { constant, each, POSITION } from '../field';
import { Thing, type NodeCall, type NodeFn } from '../node';

/** Which pixel stands at a place in a row of n, or -1 for none: the row goes on by the node's Extension */
const PLACES: Record<string, (i: number, n: number) => number> = {
  REPEAT: (i, n) => ((i % n) + n) % n,
  EXTEND: (i, n) => Math.min(Math.max(i, 0), n - 1),
  CLIP: (i, n) => (i >= 0 && i < n ? i : -1),
  MIRROR: (i, n) => {
    const m = ((i % (2 * n)) + 2 * n) % (2 * n);
    return m < n ? m : 2 * n - 1 - m;
  }
};

/** From which pixel on, and how much of each, for a place in pixels from the image's edge */
const SHARES: Record<string, (x: number) => { from: number; parts: number[] }> = {
  // Left of the image the line between two pixels belongs to the left one, elsewhere to the right one
  Closest: (x) => ({ from: x < 0 ? Math.ceil(x) - 1 : Math.floor(x), parts: [1] }),
  Linear: (x) => {
    const from = Math.floor(x - 0.5);
    const t = x - 0.5 - from;
    return { from, parts: [1 - t, t] };
  },
  // A smooth curve that does not go through the pixels
  Cubic: (x) => {
    const from = Math.floor(x - 0.5) - 1;
    const t = x - 1.5 - from;
    return { from, parts: [(1 - t) ** 3 / 6, (3 * t ** 3 - 6 * t * t + 4) / 6, (-3 * t ** 3 + 3 * t * t + 3 * t + 1) / 6, t ** 3 / 6] };
  }
};

/** An image's pixels as Blender has them in memory. A file of more than 8 bits a channel it turns to linear light first,
 * unless the image is said to hold that, or no color */
function pixelsIn(image: Image): Float32Array {
  const file = image.unchanged;
  if (file && image.colorspace === 'sRGB' && (image.float || file.depth > 32 || (file.depth === 32 && file.format === 'TIFF' && !image.alpha))) throw unsupported(`Image Texture with ${image.name}, a file of more than 8 bits a channel in sRGB`, "Set image.colorspace_settings.name to 'Non-Color', or save it with 8 bits a channel.");
  return floatsOf(image);
}

function texture(c: NodeCall, image: Image): ReturnType<NodeFn> {
  const { width: w, height: h } = image;
  const pixels = pixelsIn(image);
  const extension = c.prop('extension');
  const [place, shares] = [PLACES[extension], SHARES[c.prop('interpolation')]];
  if (!place || !shares) throw unsupported(`Image Texture's ${extension} with ${c.prop('interpolation')}`, 'Take one of the settings the node lists.');
  // The color is darkened by the alpha, after both are mixed, unless they have nothing to do with each other
  const dark = image.alphaMode === 'STRAIGHT' && image.colorspace !== 'Non-Color';
  // Without mixing, Clip leaves a pixel's room beyond the far sides
  const roomy = extension === 'CLIP' && c.prop('interpolation') === 'Closest';
  const color = each('RGBA', [c.linked('Vector') ? c.field('Vector') : POSITION], (get, put) => {
    const [x, y] = [shares(f32(get(0) * w)), shares(f32(get(0, 1) * h))];
    if (roomy) {
      if (x.from === w) x.from--;
      if (y.from === h) y.from--;
    }
    const sum: [number, number, number, number] = [0, 0, 0, 0];
    y.parts.forEach((b, j) => {
      const row = place(y.from + j, h);
      if (row >= 0) x.parts.forEach((a, i) => {
        const p = place(x.from + i, w);
        if (p >= 0) for (let k = 0; k < 4; k++) sum[k] = at(sum, k) + a * b * at(pixels, (row * w + p) * 4 + k);
      });
    });
    sum.forEach((v, k) => put(k, dark && k < 3 ? v * sum[3] : v));
  });
  return { Color: color, Alpha: each('VALUE', [color], (get, put) => put(0, get(0, 3))) };
}

export const IMAGE_NODES: Record<string, NodeFn> = {
  GeometryNodeInputImage: (c) => {
    const image = c.node.props.get('image');
    return { Image: new Thing(image instanceof Image ? image : null) };
  },
  // An image here is always one still picture: the frame says nothing
  GeometryNodeImageTexture: (c) => {
    const image = c.thing('Image');
    if (image instanceof Image && image.width && image.height) return texture(c, image);
    return { Color: constant('RGBA', [0, 0, 0, 0]), Alpha: constant('VALUE', [0]) };
  },
  GeometryNodeImageInfo: (c) => {
    const v = c.thing('Image');
    const image = v instanceof Image ? v : undefined;
    return {
      Width: constant('INT', [image?.width ?? 0]),
      Height: constant('INT', [image?.height ?? 0]),
      'Has Alpha': constant('BOOLEAN', [Number(image?.alpha ?? false)]),
      'Frame Count': constant('INT', [Number(!!image)]),
      FPS: constant('VALUE', [0])
    };
  }
};
