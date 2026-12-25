// The shaders around the samples' own (glsl/index.ts): the corner every draw is made of, the filter that takes the
// noise out, and the picture on the canvas.
import { HEAD } from './glsl/storage.ts';

/** The vertex shader of every draw: one triangle over the whole target */
export const CORNER = /* glsl */ `${HEAD}
void main() {
  gl_Position = vec4(float((gl_VertexID << 1) & 2) * 2.0 - 1.0, float(gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0);
}
`;

// ---- The noise taken out: an edge-avoiding wavelet filter over the light without the first surface's colour, wide
// where the samples vary and narrow where they agree (after Dammertz et al. 2010 and Schied et al. 2017, SVGF's
// filter without its history). The variance of a pixel's mean falls as its samples add up, so the filter fades and
// the picture ends as the samples' own mean.

const GUIDES = /* glsl */ `
uniform sampler2D uLight;
uniform sampler2D uAlbedo;
uniform sampler2D uNormal;
// The samples the sums hold
uniform float uSamples;
// The part of the targets that is drawn
uniform ivec2 uSize;

// The first surface's colour, as what the light is divided by: never nothing
vec3 colourAt(ivec2 p) { return max(texelFetch(uAlbedo, p, 0).rgb / uSamples, vec3(0.02)); }
`;

/** The light over the first surface's colour (rgb), and how far the pixel's mean may be from the truth (a: its luminance's variance) */
export const MOMENTS = /* glsl */ `${HEAD}${GUIDES}
out vec4 oLight;

float luminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  // The samples of the pixels around count as this pixel's: one pixel's few samples say little of how they vary
  float first = 0.0;
  float second = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec4 sum = texelFetch(uLight, clamp(here + ivec2(x, y), ivec2(0), uSize - 1), 0);
      first += luminance(sum.rgb);
      second += sum.a;
    }
  }
  float count = 9.0 * uSamples;
  float variance = max(second / count - (first / count) * (first / count), 0.0) / uSamples;
  vec3 colour = colourAt(here);
  float scale = luminance(colour);
  oLight = vec4(texelFetch(uLight, here, 0).rgb / uSamples / colour, variance / (scale * scale));
}
`;

/** One pass of the filter: the pixels uStep apart, each by how like this pixel's its surface and its light are */
export const FILTER = /* glsl */ `${HEAD}${GUIDES}
uniform sampler2D uFrom;
uniform int uStep;
out vec4 oLight;

float luminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  vec4 centre = texelFetch(uFrom, here, 0);
  vec4 normal = texelFetch(uNormal, here, 0) / uSamples;
  float lamp = texelFetch(uAlbedo, here, 0).a / uSamples;
  float bright = luminance(centre.rgb);
  // How much the reach changes from pixel to pixel on this surface
  float slope = max(abs(dFdx(normal.a)), abs(dFdy(normal.a)));
  float spread = 4.0 * sqrt(max(centre.a, 0.0)) + 1e-4;
  vec4 sum = vec4(0.0);
  float weights = 0.0;
  float squares = 0.0;
  const float KERNEL[3] = float[3](0.375, 0.25, 0.0625);
  for (int y = -2; y <= 2; y++) {
    for (int x = -2; x <= 2; x++) {
      ivec2 p = here + ivec2(x, y) * uStep;
      if (p.x < 0 || p.y < 0 || p.x >= uSize.x || p.y >= uSize.y) continue;
      vec4 other = texelFetch(uFrom, p, 0);
      vec4 otherNormal = texelFetch(uNormal, p, 0) / uSamples;
      float otherLamp = texelFetch(uAlbedo, p, 0).a / uSamples;
      float byNormal = pow(max(dot(normalize(normal.xyz + 1e-6), normalize(otherNormal.xyz + 1e-6)), 0.0), 64.0);
      float byDistance = exp(-abs(normal.a - otherNormal.a) / (slope * length(vec2(x, y)) * float(uStep) + 1e-3 * normal.a));
      float byLight = exp(-abs(bright - luminance(other.rgb)) / spread);
      float byLamp = exp(-40.0 * abs(lamp - otherLamp));
      float weight = KERNEL[abs(x)] * KERNEL[abs(y)] * byNormal * byDistance * byLight * byLamp;
      sum.rgb += weight * other.rgb;
      squares += weight * weight * other.a;
      weights += weight;
    }
  }
  oLight = vec4(sum.rgb / weights, squares / (weights * weights));
}
`;

/**
 * The picture on the canvas: the filtered light (uFrom; with uPlain the samples' own mean) times the first surface's
 * colour, by the look (exposure, Khronos PBR Neutral), as sRGB. The part drawn is stretched over the canvas.
 */
export const SHOW = /* glsl */ `${HEAD}${GUIDES}
uniform sampler2D uFrom;
uniform bool uPlain;
uniform vec2 uCanvas;
uniform vec2 uLook;
out vec4 oColor;

vec3 neutral(vec3 light) {
  float start = 0.76;
  float least = min(light.r, min(light.g, light.b));
  vec3 c = light - (least < 0.08 ? least - 6.25 * least * least : 0.04);
  float peak = max(c.r, max(c.g, c.b));
  if (peak < start) return c;
  float d = 1.0 - start;
  float to = 1.0 - d * d / (peak + d - start);
  c *= to / peak;
  return mix(c, vec3(to), 1.0 - 1.0 / (0.15 * (peak - to) + 1.0));
}

// The filtered light at a point between pixels, and the first surface's colour of the pixel it is in
vec3 lightAt(vec2 p) {
  vec2 q = clamp(p - 0.5, vec2(0.0), vec2(uSize - 1));
  ivec2 p0 = ivec2(floor(q));
  ivec2 p1 = min(p0 + 1, uSize - 1);
  vec2 f = q - floor(q);
  vec3 low = mix(texelFetch(uFrom, p0, 0).rgb, texelFetch(uFrom, ivec2(p1.x, p0.y), 0).rgb, f.x);
  vec3 high = mix(texelFetch(uFrom, ivec2(p0.x, p1.y), 0).rgb, texelFetch(uFrom, p1, 0).rgb, f.x);
  return mix(low, high, f.y);
}

void main() {
  vec2 p = gl_FragCoord.xy / uCanvas * vec2(uSize);
  ivec2 here = min(ivec2(p), uSize - 1);
  vec3 c = uPlain ? texelFetch(uLight, here, 0).rgb / uSamples : lightAt(p) * colourAt(here);
  c = max(c * uLook.x, vec3(0.0));
  if (uLook.y != 0.0) c = neutral(c);
  c = clamp(c, 0.0, 1.0);
  oColor = vec4(mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, 12.92 * c, lessThanEqual(c, vec3(0.0031308))), 1.0);
}
`;
