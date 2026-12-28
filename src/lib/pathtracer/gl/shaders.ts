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
// The samples a pixel's light is the mean of (where the sums are means already, uSamples is 1)
uniform float uCount;
// The part of the targets that is drawn
uniform ivec2 uSize;
// The lens: x, the radius in pixels of the disc a point far away is spread to; y, the distance kept sharp (x 0: none)
uniform vec2 uLens;

// The first surface's colour, as what the light is divided by: never nothing
vec3 colourAt(ivec2 p) { return max(texelFetch(uAlbedo, p, 0).rgb / uSamples, vec3(0.02)); }

// How far out of focus what is seen at a distance is: 0 sharp, 1 spread over some pixels by the lens. There each
// sample meets another surface, the guides are means of several, and a pixel's light belongs to its neighbours too
float blurredAt(float reach) { return smoothstep(1.0, 3.0, uLens.x * abs(reach - uLens.y) / max(reach, 1e-6)); }
`;

/**
 * The light over the first surface's colour (rgb), and how far the pixel's mean may be from the truth (a: its
 * luminance's variance). A pixel far brighter than every pixel around it is held to the brightest of those where
 * its own samples disagree: one sample that found a small bright thing by chance is a speck, not the picture.
 * With uWorth, the picture carried while the camera moved (uHistory, a: its frames) counts beside the samples,
 * each of its frames as uWorth samples: the picture goes over from the one into the other when the camera stops.
 */
export const MOMENTS = /* glsl */ `${HEAD}${GUIDES}
uniform sampler2D uHistory;
uniform float uWorth;
out vec4 oLight;

float luminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

// Each pixel's finished samples (the paths' state), read where uCounted
uniform highp usampler2D uCounts;
uniform bool uCounted;

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  // The samples of the pixels around count as this pixel's: one pixel's few samples say little of how they vary
  float first = 0.0;
  float second = 0.0;
  float most = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      ivec2 p = clamp(here + ivec2(x, y), ivec2(0), uSize - 1);
      vec4 sum = texelFetch(uLight, p, 0);
      first += luminance(sum.rgb);
      second += sum.a;
      if (x != 0 || y != 0) most = max(most, luminance(sum.rgb / uSamples / colourAt(p)));
    }
  }
  float count = 9.0 * uSamples;
  // The samples this pixel's light is the mean of: its own count where pixels differ (paths a segment at a time)
  float own = uCounted ? max(float(texelFetch(uCounts, here, 0).x), 1.0) : uCount;
  float variance = max(second / count - (first / count) * (first / count), 0.0) / own;
  vec3 colour = colourAt(here);
  float scale = luminance(colour);
  vec3 light = texelFetch(uLight, here, 0).rgb / uSamples / colour;
  float bright = luminance(light);
  // How far the pixel's own mean may be off, as a part of it: 1 where one sample is all of it, little where its
  // samples agree, as on a small thing that is bright itself
  vec4 mine = texelFetch(uLight, here, 0);
  float mean = luminance(mine.rgb) / uSamples;
  float doubt = sqrt(max(max(mine.a / uSamples - mean * mean, 0.0) / (own * max(mean * mean, 1e-12)), 1.0 / own));
  float limit = 4.0 * most + 1e-3;
  if (bright > limit) light *= mix(1.0, limit / bright, smoothstep(0.3, 0.7, doubt));
  variance /= scale * scale;
  if (uWorth > 0.0) {
    vec4 carried = texelFetch(uHistory, here, 0);
    float share = own / (carried.a * uWorth + own);
    light = mix(carried.rgb, light, share);
    variance *= share * share;
  }
  oLight = vec4(light, variance);
}
`;

/**
 * The paths' state (glsl/index.ts SEGMENT) as the sums of uTimes samples: so many times the mean of each pixel's
 * finished samples and of their luminance squared. A pixel without a finished sample shows what its path has found
 * so far.
 */
export const RESOLVE = /* glsl */ `${HEAD}
uniform highp usampler2D uPath;
uniform highp usampler2D uCounts;
uniform highp usampler2D uSums;
uniform float uTimes;
out vec4 oLight;

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  float count = float(texelFetch(uCounts, here, 0).x);
  if (count > 0.0) {
    oLight = uintBitsToFloat(texelFetch(uSums, here, 0)) * (uTimes / count);
    return;
  }
  vec3 soFar = uintBitsToFloat(texelFetch(uPath, here, 0).xyz);
  if (any(isnan(soFar)) || any(isinf(soFar))) soFar = vec3(0.0);
  float y = dot(soFar, vec3(0.2126, 0.7152, 0.0722));
  oLight = vec4(soFar, y * y) * uTimes;
}
`;

/** The samples pixels have finished, of a few pixels spread over the picture (a small target to read back) */
export const PROBE = /* glsl */ `${HEAD}
uniform highp usampler2D uCounts;
uniform ivec2 uSize;
uniform float uSide;
out vec4 oCount;

void main() {
  oCount = vec4(float(texelFetch(uCounts, ivec2(gl_FragCoord.xy / uSide * vec2(uSize)), 0).x));
}
`;

/**
 * A frame of a picture that moves, joined to the frames before (uHistory, uHistoryMoments, the guides they had in
 * uWas): the frame's light (uFrom: a smaller picture's, over the first surface's colour; uLowNormal: its normals'
 * sums) is lifted to the picture's size by the surfaces the guides found (uNormal), and each pixel takes what the
 * picture had where its surface was seen from the camera before, if the same surface is there. Out: the light and
 * the frames it is the mean of; the mean of its luminance and of that squared; and the light with its variance, for
 * the filter.
 */
export const TEMPORAL = /* glsl */ `${HEAD}${GUIDES}
uniform sampler2D uFrom;
uniform sampler2D uLowNormal;
uniform float uLowSamples;
uniform ivec2 uLowSize;
uniform sampler2D uHistory;
uniform sampler2D uHistoryMoments;
uniform sampler2D uWas;
// Whether there are frames before, and the most of them a pixel's light is the mean of
uniform float uCap;
// The camera now and of the frame before: its place, and the three of cameraBasis
uniform vec3 uCamera[4];
uniform vec3 uCameraWas[4];
layout(location = 0) out vec4 oLight;
layout(location = 1) out vec4 oMoments;
layout(location = 2) out vec4 oFilter;

float luminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  vec4 guide = texelFetch(uNormal, here, 0);
  vec3 normal = guide.xyz;
  float reach = guide.w;

  // The frame's light here: from the smaller picture's pixels around, each by how like this surface its own is
  vec2 q = (vec2(here) + 0.5) * vec2(uLowSize) / vec2(uSize) - 0.5;
  ivec2 corner = ivec2(floor(q));
  vec2 f = q - floor(q);
  vec4 now = vec4(0.0);
  float weights = 0.0;
  for (int k = 0; k < 4; k++) {
    ivec2 p = clamp(corner + ivec2(k & 1, k >> 1), ivec2(0), uLowSize - 1);
    vec4 low = texelFetch(uLowNormal, p, 0) / uLowSamples;
    float byNormal = pow(max(dot(normalize(normal + 1e-6), normalize(low.xyz + 1e-6)), 0.0), 16.0);
    float byReach = exp(-abs(reach - low.w) / (0.05 * reach + 1e-4));
    float weight = ((k & 1) == 0 ? 1.0 - f.x : f.x) * ((k >> 1) == 0 ? 1.0 - f.y : f.y) * byNormal * byReach;
    now += weight * texelFetch(uFrom, p, 0);
    weights += weight;
  }
  if (weights > 1e-4) now /= weights;
  else now = texelFetch(uFrom, clamp(ivec2(floor(q + 0.5)), ivec2(0), uLowSize - 1), 0);
  float bright = luminance(now.rgb);

  // Where the surface was in the picture before
  vec4 before = vec4(0.0);
  vec4 momentsBefore = vec4(0.0);
  if (uCap > 0.0) {
    vec2 film = vec2(float(here.x) + 0.5, float(uSize.y - 1 - here.y) + 0.5) / vec2(uSize);
    vec3 direction = normalize(uCamera[1] + uCamera[2] * (2.0 * film.x - 1.0) + uCamera[3] * (1.0 - 2.0 * film.y));
    // (a ray that met nothing: as far as counts as endlessly far)
    vec3 from = uCamera[0] + direction * min(reach, 1.0e18) - uCameraWas[0];
    float far = length(from);
    float along = dot(from, uCameraWas[1]) / dot(uCameraWas[1], uCameraWas[1]);
    if (along > 0.0) {
      vec2 was = vec2(dot(from, uCameraWas[2]) / dot(uCameraWas[2], uCameraWas[2]), dot(from, uCameraWas[3]) / dot(uCameraWas[3], uCameraWas[3])) / along;
      vec2 at = vec2((was.x + 1.0) * 0.5 * float(uSize.x), float(uSize.y) - (1.0 - was.y) * 0.5 * float(uSize.y)) - 0.5;
      ivec2 first = ivec2(floor(at));
      vec2 g = at - floor(at);
      float sum = 0.0;
      for (int k = 0; k < 4; k++) {
        ivec2 p = first + ivec2(k & 1, k >> 1);
        if (p.x < 0 || p.y < 0 || p.x >= uSize.x || p.y >= uSize.y) continue;
        vec4 old = texelFetch(uWas, p, 0);
        bool same = abs(min(old.w, 1.0e18) - far) < 0.05 * far + 1e-4 && (dot(normal, old.xyz) > 0.8 || (dot(normal, normal) < 0.01 && dot(old.xyz, old.xyz) < 0.01));
        if (!same) continue;
        float weight = ((k & 1) == 0 ? 1.0 - g.x : g.x) * ((k >> 1) == 0 ? 1.0 - g.y : g.y);
        before += weight * texelFetch(uHistory, p, 0);
        momentsBefore += weight * texelFetch(uHistoryMoments, p, 0);
        sum += weight;
      }
      if (sum > 0.05) {
        before /= sum;
        momentsBefore /= sum;
      } else {
        before = vec4(0.0);
      }
    }
  }
  float kept = min(before.a, uCap);
  float frames = kept + 1.0;
  vec3 light = (before.rgb * kept + now.rgb) / frames;
  vec2 moments = (momentsBefore.xy * kept + vec2(bright, bright * bright)) / frames;
  // How far the mean may be from the truth: from the frames once there are a few, before that from the frame's own pixels
  float variance = frames < 4.0 ? now.a / frames : max(moments.y - moments.x * moments.x, 0.0) / frames;
  oLight = vec4(light, frames);
  oMoments = vec4(moments, 0.0, 0.0);
  oFilter = vec4(light, variance);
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
  float blurred = blurredAt(normal.a);
  // How much the reach changes from pixel to pixel on this surface
  // (from the pixels beside: the derivative the device offers is one for each block of 2 × 2 pixels, which shows as stripes)
  float slope = max(
    min(abs(texelFetch(uNormal, min(here + ivec2(1, 0), uSize - 1), 0).a / uSamples - normal.a), abs(texelFetch(uNormal, max(here - ivec2(1, 0), ivec2(0)), 0).a / uSamples - normal.a)),
    min(abs(texelFetch(uNormal, min(here + ivec2(0, 1), uSize - 1), 0).a / uSamples - normal.a), abs(texelFetch(uNormal, max(here - ivec2(0, 1), ivec2(0)), 0).a / uSamples - normal.a))
  );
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
      // Two pixels both out of focus are not held apart by their surfaces: the lens mixes those
      float soft = min(blurred, blurredAt(otherNormal.a));
      float byNormal = mix(pow(max(dot(normalize(normal.xyz + 1e-6), normalize(otherNormal.xyz + 1e-6)), 0.0), 64.0), 1.0, soft);
      float byDistance = mix(exp(-abs(normal.a - otherNormal.a) / (slope * length(vec2(x, y)) * float(uStep) + 1e-3 * normal.a)), 1.0, soft);
      // By how far both may be from the truth: against this pixel's own doubt alone, a pixel no bright sample has
      // reached yet shuts out its neighbours that one has, and the picture loses that light. The other's doubt counts
      // up to three times this one's: a speck, far less sure than all around it, stays out
      float doubt = max(centre.a, 0.0);
      float byLight = exp(-abs(bright - luminance(other.rgb)) / (4.0 * sqrt(doubt + min(max(other.a, 0.0), 3.0 * doubt)) + 1e-4));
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
 * colour, by the look (exposure, Khronos PBR Neutral), as sRGB; with uLinear the light as it is. The part drawn is
 * stretched over the canvas.
 */
export const SHOW = /* glsl */ `${HEAD}${GUIDES}
uniform sampler2D uFrom;
uniform bool uPlain;
uniform vec2 uCanvas;
uniform vec2 uLook;
uniform bool uLinear;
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
  if (uLinear) {
    oColor = vec4(max(c, vec3(0.0)), 1.0);
    return;
  }
  c = max(c * uLook.x, vec3(0.0));
  if (uLook.y != 0.0) c = neutral(c);
  c = clamp(c, 0.0, 1.0);
  oColor = vec4(mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, 12.92 * c, lessThanEqual(c, vec3(0.0031308))), 1.0);
}
`;
