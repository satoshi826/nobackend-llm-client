// Pictures, whose files a .blend file holds
import { readImage } from '../image-file';
import { png } from '../png';
import type { Image } from '../scene';
import type { Fields, Rec } from './rec';
import { getProps, rnaPlaces, setProps } from './tables';
import type { BlendWriter } from './writer';

const FROM_FILE = 1;
const FIRST_TILE = 1001;

export function writeImage(w: BlendWriter, i: Image, id: Fields): Rec {
  const file = i.unchanged?.bytes ?? (i.width ? made(i) : undefined);
  const rec = w.one('Image', {
    id, source: FROM_FILE, type: 0, colorspace_settings: { name: i.colorspace, interop_id: '' }, stereo3d_format: w.data('Stereo3dFormat'), tiles: w.listed('ImageTile', [{ tile_number: FIRST_TILE, gen_x: i.width, gen_y: i.height }]), gen_x: i.width, gen_y: i.height,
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

/** Gives false where the file does not hold the picture, or one bpy cannot read */
export function readPicture(r: Rec, i: Image): boolean {
  const packed = r.list('packedfiles')[0];
  const bytes = packed?.to('packedfile')?.raw('data');
  const got = bytes && readImage(bytes.slice());
  const props = getProps([r], rnaPlaces('Image'));
  i.path = r.text('name');
  i.colorspace = r.inner('colorspace_settings').text('name') === 'sRGB' ? 'sRGB' : 'Non-Color';
  i.alphaMode = props.get('alpha_mode') === 'CHANNEL_PACKED' ? 'CHANNEL_PACKED' : 'STRAIGHT';
  if (!got) return false;
  Object.assign(i, { file: got.file, width: got.width, height: got.height, alpha: got.alpha, held: true });
  return true;
}
