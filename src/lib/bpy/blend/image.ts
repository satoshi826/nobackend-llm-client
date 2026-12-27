// Pictures, whose files a .blend file holds
import { COLORSPACES, png, readImage, toLinear, toSrgb, writeExr, type Image } from './core';
import type { Fields, Rec } from './rec';
import { getProps, rnaPlaces, setProps } from './tables';
import type { BlendWriter } from './writer';

const FROM_FILE = 1;
const GENERATED = 4;
/** The type of an image that is generated */
const UV_TEST = 2;
/** What an image without a file is made of: one color, or else a grid to test with */
const BLANK = 0;
const WITH_ALPHA = 32;
const WITHOUT_ALPHA = 24;
/** Bits of what it is generated as: floats, not bytes; and that it is no other tile's */
const FLOATS = 1;
const OWN = 2;
const MOST_PIXELS = 2 ** 26;
const FIRST_TILE = 1001;

export function writeImage(w: BlendWriter, i: Image, id: Fields): Rec {
  // One that lies beside the file is named alone, as when it was read
  const away = i.unchanged !== undefined && w.beside.get(i) === i.unchanged;
  const fill = away || i.unchanged || i.packed ? undefined : fillOf(i);
  const file = away || fill ? undefined : (i.unchanged?.bytes ?? (i.width ? made(i) : undefined));
  const [gen_x, gen_y] = away ? [0, 0] : [i.width, i.height];
  const rec = w.one('Image', {
    id, source: fill ? GENERATED : FROM_FILE, type: fill ? UV_TEST : 0, colorspace_settings: { name: i.colorspace, interop_id: '' }, stereo3d_format: w.data('Stereo3dFormat'), tiles: w.listed('ImageTile', [{ tile_number: FIRST_TILE, gen_x, gen_y, ...(fill && { gen_type: BLANK, gen_color: fill, gen_depth: i.alpha ? WITH_ALPHA : WITHOUT_ALPHA, gen_flag: OWN | (i.float ? FLOATS : 0) }) }]), gen_x, gen_y,
    packedfiles: w.listed('ImagePackedFile', file ? [{ packedfile: w.data('PackedFile', { size: file.length, data: w.raw(file) }), tile_number: FIRST_TILE, filepath: i.path }] : [])
  });
  setProps([rec], rnaPlaces('Image'), [['alpha_mode', i.alphaMode], ['filepath_raw', i.path]]);
  return rec;
}
/** The color all pixels of an image have, as Blender keeps it for one nobody painted */
function fillOf({ pixels, float }: Image): number[] | undefined {
  const color = [0, 1, 2, 3].map((c) => pixels[c]);
  if (!color.every((x) => x !== undefined) || pixels.some((x, k) => x !== color[k % 4])) return undefined;
  return color.map((x, c) => (float ? (c < 3 ? toSrgb(x) : x) : x / 255));
}
/** The pixels a script gave, as a PNG, or those that are floats as Blender packs them */
function made(i: Image): Uint8Array {
  const { width, height, alpha, pixels } = i;
  if (pixels instanceof Float32Array) return writeExr({ width, height, alpha, pixels });
  const channels = alpha ? 4 : 3;
  const rows = new Uint8Array(width * height * channels);
  for (let i = 0; i < width * height; i++) {
    const from = ((height - 1 - Math.floor(i / width)) * width + (i % width)) * 4;
    rows.set(pixels.subarray(from, from + channels), i * channels);
  }
  return png(width, height, channels, rows);
}

/** Takes a picture's file. held: it is in the .blend; false where bpy cannot read it */
export function setPicture(i: Image, bytes: Uint8Array | undefined, held: boolean): boolean {
  let got: ReturnType<typeof readImage>;
  try {
    got = bytes && readImage(bytes.slice());
  } catch {
    // A picture that is broken is one that is not there: the rest of the file does without it
  }
  if (got) Object.assign(i, { file: got.file, width: got.width, height: got.height, alpha: got.alpha, float: got.float === true, held });
  return got !== undefined;
}
/** Gives false where the file does not hold the picture, or one bpy cannot read */
export function readPicture(r: Rec, i: Image): boolean {
  const packed = r.list('packedfiles')[0];
  const props = getProps([r], rnaPlaces('Image'));
  i.path = r.text('name');
  i.colorspace = COLORSPACES.find((x) => x === r.inner('colorspace_settings').text('name')) ?? 'Non-Color';
  i.alphaMode = props.get('alpha_mode') === 'CHANNEL_PACKED' ? 'CHANNEL_PACKED' : 'STRAIGHT';
  return setPicture(i, packed?.to('packedfile')?.raw('data'), true) || generate(r, i);
}
/** The color an image is filled with that Blender made and holds no pixels of */
function generate(r: Rec, i: Image): boolean {
  const tile = r.list('tiles')[0];
  if (r.num('source') !== GENERATED || tile?.num('gen_type') !== BLANK) return false;
  const [width, height] = [tile.num('gen_x'), tile.num('gen_y')];
  if (!(width > 0 && height > 0 && width * height <= MOST_PIXELS)) return false;
  const float = (tile.num('gen_flag') & FLOATS) !== 0;
  const color = tile.nums('gen_color').map((x, c) => (float ? (c < 3 ? toLinear(x) : x) : Math.round(Math.max(0, Math.min(1, x)) * 255)));
  const pixels = float ? new Float32Array(width * height * 4) : new Uint8Array(width * height * 4);
  pixels.forEach((_, k) => (pixels[k] = color[k % 4] ?? 0));
  Object.assign(i, { width, height, float, alpha: tile.num('gen_depth') === WITH_ALPHA, pixels });
  return true;
}
