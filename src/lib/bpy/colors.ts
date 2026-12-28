// Color attributes of a mesh: linear colors with alpha on its vertices or its face corners
import { f32 } from './math';
import type { MeshData } from './mesh';

export interface ColorAttribute {
  name: string;
  /** Bytes hold sRGB, so they keep fewer colors */
  type: 'FLOAT_COLOR' | 'BYTE_COLOR';
  domain: 'POINT' | 'CORNER';
  /** Linear, four numbers per vertex or corner */
  v: number[];
}

export const toSrgb = (x: number): number => (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055);
export const toLinear = (x: number): number => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);

/** From which linear value on Blender takes each byte of sRGB from 1 to 255: measured, as its curve is a quick one that lies a little off
 * the true one */
const BYTE_FROM = Float32Array.of(
  .00015176348, .0004552905, .0007588175, .0010623444, .0013658715, .0016693984, .0019729254, .0022764525, .0025799794, .0028835065, .0031885048,
  .003509536, .003848261, .0042053848, .004582218, .004976922, .0053895945, .005823123, .0062772045, .0067510162, .0072448496, .00775898, .008293675,
  .008849196, .009425799, .010023717, .010643181, .011284424, .011947653, .012633073, .013340886, .014071276, .014824433, .015600516, .016399698,
  .017222136, .018067984, .01893739, .019830493, .020747418, .021688297, .022656482, .023651036, .024669701, .025712699, .026780253, .027872568,
  .028989866, .030132359, .031300254, .03249378, .033716332, .03496796, .036244787, .037546866, .038874257, .040227033, .041605223, .043008905,
  .044440243, .045908574, .04740432, .04892764, .05047874, .052057747, .053664874, .05530028, .056964137, .058656584, .06037785, .06212801,
  .063907266, .06571577, .06755368, .06942114, .071318276, .07324528, .07520229, .07718944, .079206854, .081254676, .08333303, .08544207, .08758197,
  .08975277, .091954626, .09418769, .096452065, .09874787, .101075195, .10343424, .10582503, .10824772, .11070239, .11318916, .1157082, .1182595,
  .12084328, .12345956, .12610845, .12879007, .13150445, .13425176, .13703208, .13984545, .14269201, .14557183, .14848496, .15143155, .15441163,
  .1574253, .1604727, .16355379, .16666867, .16981745, .17300026, .17621706, .17948373, .1827875, .18612503, .1894966, .19290228, .19634219,
  .1998165, .20332529, .20686874, .21044694, .21406002, .2177081, .22139132, .2251099, .22886385, .23265332, .23647837, .24033926, .24423604,
  .24816893, .25213793, .25614312, .26018485, .264263, .26839623, .27257034, .27678, .28102517, .285306, .28962258, .29397485, .29836276, .30278662,
  .30724615, .31174153, .31627294, .32084027, .32544348, .33008257, .33475783, .33946908, .34421647, .349, .35382187, .35872078, .36365816,
  .36863422, .37364915, .37870285, .3837957, .38892755, .39409864, .39930904, .40455887, .4098483, .4151772, .42054588, .42595443, .43140292,
  .43689132, .44242004, .44798884, .45359784, .45924756, .46493763, .47066838, .47643974, .48225203, .48810527, .4939994, .4999347, .5059111,
  .5119288, .5179878, .52408856, .5302305, .5364142, .5426397, .5489071, .5552163, .5615675, .56796086, .5743963, .5808741, .5873943, .5939567,
  .6005618, .60720927, .6138997, .6206329, .6274089, .6342279, .64108974, .6479947, .6549429, .6619345, .66896915, .67604744, .6831692, .69033444,
  .6975433, .70479596, .7120925, .7194327, .726817, .73424536, .7417177, .74923444, .75679505, .7644002, .7720498, .7797436, .787482, .7952651,
  .8030928, .81096536, .8188826, .82684475, .83485186, .8429039, .85100114, .85914326, .86733097, .8755637, .88384175, .8921652, .90053433,
  .90894854, .9174087, .9259142, .93446606, .9430629, .9517061, .9603948, .9691299, .97791034, .98673743, .9956104
);
/** The byte of sRGB Blender keeps a linear value as; one past all bounds, or that is no number, is 0 there */
function srgbByte(x: number): number {
  if (!(x < 2 ** 64)) return 0;
  const v = f32(x);
  let [low, high] = [0, 255];
  while (low < high) {
    const mid = (low + high) >> 1;
    if (v >= (BYTE_FROM[mid] ?? 1)) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** A color as an attribute of this type keeps it; srgb: it is given in sRGB */
export function keptColor(type: ColorAttribute['type'], color: number[], srgb = false): number[] {
  if (type === 'FLOAT_COLOR') return color.map((x, i) => f32(srgb && i < 3 ? toLinear(x) : x));
  return color.map((x, i) => {
    const byte = (i < 3 && !srgb ? srgbByte(x) : Math.round(Math.min(1, Math.max(0, x)) * 255) || 0) / 255;
    return f32(i < 3 ? toLinear(byte) : byte);
  });
}

/** A new attribute: white */
export const newColors = (me: MeshData, name: string, type: ColorAttribute['type'], domain: ColorAttribute['domain']): ColorAttribute => ({
  name, type, domain, v: Array.from({ length: (domain === 'POINT' ? me.vertCount : me.loopCount) * 4 }, () => 1)
});

/** An attribute's numbers as they are mixed: bytes hold sRGB */
export const heldColors = ({ type, v }: Pick<ColorAttribute, 'type' | 'v'>): number[] => (type === 'FLOAT_COLOR' ? v : v.map((x, i) => (i % 4 === 3 ? x : toSrgb(x))));
/** The attribute's numbers of mixed ones */
export const shownColors = (type: ColorAttribute['type'], held: number[]): number[] =>
  held.map((x, i) => {
    if (type === 'FLOAT_COLOR') return f32(x);
    const byte = Math.round(x * 255) / 255;
    return f32(i % 4 === 3 ? byte : toLinear(byte));
  });
