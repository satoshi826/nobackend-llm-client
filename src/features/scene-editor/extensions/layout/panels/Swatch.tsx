// A material as a sphere in a small studio: a wall, a floor ruled into tiles as the view draws its own (not a
// checker, which reads as "transparent"), and a window out of sight at the upper left. What the material does to
// those shapes tells it apart, even in one colour: the window mirrored sharp, blurred or not at all (polish,
// roughness, a clear coat); the floor mirrored and tinted in a metal; the floor seen through a clear one upside
// down, the smaller the higher its index of refraction, blurred when frosted, tinted by its absorption, rainbow-edged
// with dispersion; a weave and a bright rim for cloth; a halo for what glows; the window drawn out into a streak
// along the direction of anisotropy, across the fine lines of brushing; colours that turn from the middle to the edge under a thin film; a glow from inside, on the
// side away from the window, where light passes through (wax) or scatters in (jade), and less reflection where the
// material reflects less (rubber). Small
// differences are drawn larger than they are, so the swatches read apart; the values drawn are the material's own,
// so a custom or proposed material reads as well as a preset. This is the one place to swap for pictures the path
// tracer renders, should they cost little to download.
import { useId } from 'preact/hooks';
import { cx } from '../../../../../components/ui';
import { hexOf } from '../../../../../lib/scene/color';
import type { MaterialValues, Vec3 } from '../../../../../lib/scene/model';

const scale = (c: Vec3, k: number): Vec3 => [c[0] * k, c[1] * k, c[2] * k];
const times = (a: Vec3, b: Vec3): Vec3 => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
const plus = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const toward = (c: Vec3, to: number, k: number): Vec3 => [c[0] + (to - c[0]) * k, c[1] + (to - c[1]) * k, c[2] + (to - c[2]) * k];
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The studio, linear sRGB: its wall, the floor and the floor's lines */
const WALL: Vec3 = [0.035, 0.04, 0.05];
const FLOOR: Vec3 = [0.16, 0.15, 0.14];
const LINE: Vec3 = [0.4, 0.38, 0.36];
/** The floor's lines in a box 24 wide and 8 deep, the horizon at its top: rows nearer apart toward it, and columns
 *  meeting above it */
const RULES = (() => {
  const rows = [1.2, 2.6, 4.8].map((y) => `M0 ${y}H24`);
  const columns = [-4, -3, -2, -1, 0, 1, 2, 3, 4].map((j) => `M${12 + j * 2} 0L${12 + j * 7} 8`);
  return [...rows, ...columns].join('');
})();
/** The sphere */
const CX = 12;
const CY = 11;
const R = 7.6;


export function Swatch({ material: m, class: className = 'size-4' }: { material: MaterialValues; class?: string }) {
  const id = useId();
  // Glass that scatters what it lets in shows a body lit from inside, not what lies behind it
  const milky = m.transmission > 0.5 && m.scatter > 0.3;
  const clear = m.transmission > 0.5 && !milky;
  const glowing = m.emissive.some((c) => c > 0) && m.emissiveStrength > 0;
  const cloth = m.sheenColor.some((c) => c > 0);
  const metal = m.metallic > 0.5;
  const coat = m.clearcoat * (1 - m.clearcoatRoughness);
  // How much of the window a surface mirrors, and how blurred: a metal all of it, a dielectric less as it roughens,
  // none from about 0.7 (drawn stronger than a dielectric's few per cent, so that plastic and matte read apart), and
  // less as its reflection is turned down
  const mirror = glowing || cloth ? 0 : metal ? 1 : clamp(1.4 * (1 - m.roughness / 0.7), 0, 1) * Math.sqrt(m.specular);
  const brushed = m.anisotropy > 0.2;
  const film = m.iridescence > 0.2;
  // The light inside, and its colour where it comes out
  const inner = Math.max(m.diffuseTransmission, milky ? m.scatter : 0);
  // (in a scattering solid the attenuation is how dense it is, the scatter colour what it shows)
  const through = times(m.baseColor, milky ? m.scatterColor : m.diffuseTransmissionColor);
  const blur = m.roughness * 1.8;
  // Through a clear sphere the floor is the smaller the higher the index (water large, glass less, diamond tiny)
  const bend = clamp((m.ior - 1) / 0.5, 0.3, 3);
  const lens = 1.5 / bend;
  const tint: Vec3 | null = clear && m.attenuationDistance > 0 ? m.attenuationColor : null;
  const lit = milky ? through : m.baseColor;
  const body: [Vec3, Vec3, Vec3] = glowing
    ? [toward(m.emissive, 1, 0.9), toward(m.emissive, 1, 0.55), m.emissive]
    : metal
      ? [scale(m.baseColor, 0.5), scale(m.baseColor, 0.25), scale(m.baseColor, 0.04)]
      : // Lit from the window, well under white (linear values), so the window's reflection shows on a white one; a
        // rough surface shades softly, a smooth one from bright to dark; light from inside fills the dark side with its colour
        [scale(lit, 0.4 + 0.05 * mirror), plus(scale(lit, 0.3 - 0.06 * mirror), scale(through, 0.1 * inner)), plus(scale(lit, 0.15 - 0.09 * mirror), scale(through, 0.35 * inner))];
  const u = (name: string) => `url(#${id}${name})`;
  return (
    <svg viewBox="0 0 24 24" class={cx('shrink-0', className)} aria-hidden="true">
      <defs>
        <clipPath id={`${id}t`}>
          <rect width="24" height="24" rx="5" />
        </clipPath>
        <clipPath id={`${id}s`}>
          <circle cx={CX} cy={CY} r={R} />
        </clipPath>
        <linearGradient id={`${id}w`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color={hexOf(scale(WALL, 2.2))} />
          <stop offset="1" stop-color={hexOf(WALL)} />
        </linearGradient>
        <radialGradient id={`${id}b`} cx="0.36" cy="0.3" r="0.78">
          <stop offset="0" stop-color={hexOf(body[0])} />
          <stop offset="0.55" stop-color={hexOf(body[1])} />
          <stop offset="1" stop-color={hexOf(body[2])} />
        </radialGradient>
        <radialGradient id={`${id}i`} cx="0.62" cy="0.7" r="0.6">
          <stop offset="0" stop-color={hexOf(toward(through, 1, 0.15))} stop-opacity={inner} />
          <stop offset="1" stop-color={hexOf(through)} stop-opacity="0" />
        </radialGradient>
        {/* A thin film's colours, from what it shows head-on in the middle to what it shows at a slant at the edge;
            a thicker film starts further round */}
        <radialGradient id={`${id}h`} cx="0.36" cy="0.3" r="0.85">
          {[0, 1, 2, 3].map((k) => (
            <stop key={k} offset={k / 3} stop-color={`hsl(${(m.iridescenceThickness * 0.6 - k * 70 + 360) % 360} 85% 55%)`} />
          ))}
        </radialGradient>
        <radialGradient id={`${id}g`}>
          <stop offset="0.55" stop-color={hexOf(m.emissive)} stop-opacity="0.85" />
          <stop offset="1" stop-color={hexOf(m.emissive)} stop-opacity="0" />
        </radialGradient>
        {/* The floor, its surface the fill and its lines the colour of where it is used */}
        <g id={`${id}f`}>
          <rect width="24" height="8" />
          <path d={RULES} fill="none" stroke="currentColor" stroke-width="1" vector-effect="non-scaling-stroke" />
        </g>
        <filter id={`${id}r`} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation={blur} />
        </filter>
        <filter id={`${id}q`} x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation={m.roughness * 6} />
        </filter>
      </defs>
      <g clip-path={u('t')}>
        <rect width="24" height="16" fill={u('w')} />
        <use href={`#${id}f`} y="16" fill={hexOf(FLOOR)} style={{ color: hexOf(LINE) }} />
        {glowing ? <circle cx={CX} cy={CY} r={R + 4} fill={u('g')} /> : <ellipse cx={CX} cy={CY + R + 0.6} rx={R * 0.8} ry="1.3" fill="#000" opacity={0.45 * (1 - 0.5 * inner)} />}
        {clear ? (
          <g clip-path={u('s')}>
            {/* The floor upside down in the upper part, the wall below its bowed horizon, as through a ball lens;
                frosted glass blurs them */}
            <g filter={m.roughness > 0.05 ? u('q') : undefined}>
              <rect x={CX - R} y={CY - R} width={R * 2} height={R * 2} fill={hexOf(WALL)} />
              <use href={`#${id}f`} transform={`translate(${CX} ${CY + 1}) scale(${lens} ${-lens}) translate(-12 0)`} fill={hexOf(FLOOR)} style={{ color: "#fff" }} />
              {tint && <rect x={CX - R} y={CY - R} width={R * 2} height={R * 2} fill={hexOf(tint)} style={{ mixBlendMode: 'multiply' }} />}
            </g>
            {m.roughness > 0.05 && <circle cx={CX} cy={CY} r={R} fill="#fff" opacity="0.28" />}
            {m.dispersion > 0 && (
              <g fill="none" stroke-width="1.1" opacity="0.9">
                <circle cx={CX} cy={CY} r={R - 0.7} stroke="#ff5c5c" stroke-dasharray="3 6" />
                <circle cx={CX} cy={CY} r={R - 1.6} stroke="#5cff86" stroke-dasharray="3 6" stroke-dashoffset="3" />
                <circle cx={CX} cy={CY} r={R - 2.5} stroke="#5c8cff" stroke-dasharray="3 6" stroke-dashoffset="6" />
              </g>
            )}
          </g>
        ) : (
          <circle cx={CX} cy={CY} r={R} fill={u('b')} />
        )}
        {inner > 0 && <circle cx={CX} cy={CY} r={R} fill={u('i')} />}
        {metal && (
          <g clip-path={u('s')} filter={blur > 0.2 ? u('r') : undefined}>
            <use href={`#${id}f`} transform={`translate(${CX} ${CY + 0.8}) scale(0.75 1) translate(-12 0)`} fill={hexOf(scale(m.baseColor, 0.12))} style={{ color: hexOf(scale(m.baseColor, 0.9)) }} />
          </g>
        )}
        {cloth && (
          <g clip-path={u('s')}>
            <path d="M0 4l20 20M0 8l16 16M0 0l24 24M4 0l20 20M8 0l16 16M24 4 4 24M24 8 8 24M24 0 0 24M20 0 0 20M16 0 0 16" stroke={hexOf(scale(m.baseColor, 0.3))} stroke-width="1" opacity="0.7" />
            <circle cx={CX} cy={CY} r={R - 0.9} fill="none" stroke={hexOf(toward(m.sheenColor, 1, 0.6))} stroke-width="1.8" opacity="0.85" />
          </g>
        )}
        {film && <circle cx={CX} cy={CY} r={R} fill={u('h')} opacity={0.75 * m.iridescence} style={{ mixBlendMode: 'screen' }} />}
        {/* The window, mirrored; with anisotropy drawn out into a streak along its direction (the texture's u,
            turned), across the fine lines that brushing leaves */}
        {brushed ? (
          <g clip-path={u('s')} transform={`rotate(${(-m.anisotropyRotation * 180) / Math.PI} ${CX} ${CY})`}>
            <path d={Array.from({ length: 15 }, (_, i) => `M${4.3 + i * 1.1} 0V24`).join('')} stroke="#fff" stroke-width="0.35" opacity="0.18" />
            <ellipse cx={CX} cy="6.6" rx={R * (0.4 + 0.55 * m.anisotropy)} ry={1 + blur * 0.3} fill="#fff" opacity={mirror * 0.9} filter={u('r')} />
          </g>
        ) : (
          mirror > 0.02 && <rect x="6.8" y="5" width="4.6" height="3.2" rx="0.7" fill="#fff" opacity={mirror} filter={blur > 0.2 ? u('r') : undefined} />
        )}
        {/* A clear coat mirrors it crisp over whatever is under, and the floor's light along the lower edge */}
        {coat > 0.5 && (
          <>
            <rect x="7" y="5.2" width="4.2" height="2.8" rx="0.6" fill="#fff" />
            <path d={`M${CX - R + 1.5} ${CY + 3.5}a${R - 0.5} ${R - 0.5} 0 0 0 ${2 * R - 3} 0`} fill="none" stroke="#fff" stroke-width="0.9" opacity="0.7" stroke-linecap="round" />
          </>
        )}
        {/* The edge: brighter and wider round a clear sphere, the more it bends light */}
        <circle cx={CX} cy={CY} r={R} fill="none" stroke="#fff" stroke-opacity={clear ? 0.3 + 0.2 * bend : 0.1} stroke-width={clear ? 0.5 + 0.35 * bend : 0.6} />
      </g>
    </svg>
  );
}
