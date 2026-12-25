// Pictures, whose files a .blend file holds
import { png, readImage, type Image } from './core';
import type { Fields, Rec } from './rec';
import { getProps, rnaPlaces, setProps } from './tables';
import type { BlendWriter } from './writer';

const FROM_FILE = 1;
const GENERATED = 4;
/** What an image without a file is made of: one color, or else a grid to test with */
const BLANK = 0;
const WITH_ALPHA = 32;
const MOST_PIXELS = 2 ** 26;
const FIRST_TILE = 1001;

export function writeImage(w: BlendWriter, i: Image, id: Fields): Rec {
  // One that lies beside the file is named alone, as when it was read
  const away = i.unchanged !== undefined && w.beside.get(i) === i.unchanged;
  const file = away ? undefined : (i.unchanged?.bytes ?? (i.width ? made(i) : undefined));
  const [gen_x, gen_y] = away ? [0, 0] : [i.width, i.height];
  const rec = w.one('Image', {
    id, source: FROM_FILE, type: 0, colorspace_settings: { name: i.colorspace, interop_id: '' }, stereo3d_format: w.data('Stereo3dFormat'), tiles: w.listed('ImageTile', [{ tile_number: FIRST_TILE, gen_x, gen_y }]), gen_x, gen_y,
    packedfiles: w.listed('ImagePackedFile', file ? [{ packedfile: w.data('PackedFile', { size: file.length, data: w.raw(file) }), tile_number: FIRST_TILE, filepath: i.path }] : [])
  });
  setProps([rec], rnaPlaces('Image'), [['alpha_mode', i.alphaMode], ['filepath_raw', i.path]]);
  return rec;
}
/** The pixels a script gave, as a PNG */
function made(i: Image): Uint8Array {
  const stride = i.width * 4;
  const rows = new Uint8Array(stride * i.height);
  for (let y = 0; y < i.height; y++) rows.set(i.pixels.subarray((i.height - 1 - y) * stride, (i.height - y) * stride), y * stride);
  return png(i.width, i.height, 4, rows);
}

/** Takes a picture's file. held: it is in the .blend; false where bpy cannot read it */
export function setPicture(i: Image, bytes: Uint8Array | undefined, held: boolean): boolean {
  let got: ReturnType<typeof readImage>;
  try {
    got = bytes && readImage(bytes.slice());
  } catch {
    // A picture that is broken is one that is not there: the rest of the file does without it
  }
  if (got) Object.assign(i, { file: got.file, width: got.width, height: got.height, alpha: got.alpha, held });
  return got !== undefined;
}
/** Gives false where the file does not hold the picture, or one bpy cannot read */
export function readPicture(r: Rec, i: Image): boolean {
  const packed = r.list('packedfiles')[0];
  const props = getProps([r], rnaPlaces('Image'));
  i.path = r.text('name');
  i.colorspace = r.inner('colorspace_settings').text('name') === 'sRGB' ? 'sRGB' : 'Non-Color';
  i.alphaMode = props.get('alpha_mode') === 'CHANNEL_PACKED' ? 'CHANNEL_PACKED' : 'STRAIGHT';
  return setPicture(i, packed?.to('packedfile')?.raw('data'), true) || generate(r, i);
}
/** The color an image is filled with that Blender made and holds no pixels of */
function generate(r: Rec, i: Image): boolean {
  const tile = r.list('tiles')[0];
  if (r.num('source') !== GENERATED || tile?.num('gen_type') !== BLANK) return false;
  const [width, height] = [tile.num('gen_x'), tile.num('gen_y')];
  if (!(width > 0 && height > 0 && width * height <= MOST_PIXELS)) return false;
  const color = tile.nums('gen_color').map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255));
  Object.assign(i, { width, height, alpha: tile.num('gen_depth') === WITH_ALPHA, pixels: new Uint8Array(width * height * 4).map((_, k) => color[k % 4] ?? 0) });
  return true;
}
