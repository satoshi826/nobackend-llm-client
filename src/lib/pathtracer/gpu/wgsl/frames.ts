// The kernels that put a film's frames together (gpu/frames.ts): each its own shader, bound to its own buffers.
//
// A frame is kept as two buffers of one entry a pixel: its surfaces (wgsl/surfaces.ts: a vec4f) and its light (the
// denoised picture over the first surface's colour: r, g, b as four 16-bit floats in a vec2u, the fourth 1). The
// frames around one are brought to it (match, bring), what the nearest agree on is found (middle) and the noise
// there (levels, median), and those that are no further from the middle than noise puts them are averaged (join).

/** The side of the squares, in pixels, over which the noise's level is taken */
export const BLOCK = 40;
/** The frames nearest a frame, on each side, whose median is what a frame is compared with */
export const NEAR = 2;
/** The most frames on each side that are put together (the uniform block holds a weight for each) */
export const REACH_MAX = 3;

/** The uniform block's bytes */
export const FILM_BYTES = 64;
/** Where its fields are: in 32-bit words */
export const FILM = { width: 0, height: 1, step: 2, flags: 3, layer: 4, has: 5, k1: 6, k2: 7, least: 8, most: 9, weights: 12 } as const;
/** match's flags: the first step of a search that starts at the pixel itself, and the last step */
export const FIRST = 1;
export const LAST = 2;

const SHARED = /* wgsl */ `
struct Film {
  width: u32,
  height: u32,
  // match: how far the neighbours are whose answers a pixel tries, and FIRST | LAST
  step: u32,
  flags: u32,
  // bring: the layer written. The layers: for the frame k before 2 * (k - 1), for the frame k after 2 * (k - 1) + 1
  layer: u32,
  // The layers there are, a bit each
  has: u32,
  // join: a frame counts in full up to k1 times the noise's level from the middle, and not at all from k2 times
  k1: f32,
  k2: f32,
  // The least and the most the noise is taken to be
  least: f32,
  most: f32,
  // The weight of the frames k before and after, at k - 1
  weights: vec4f,
}
@group(0) @binding(0) var<uniform> film: Film;

fn halves(v: vec2u) -> vec4f { return vec4f(unpack2x16float(v.x), unpack2x16float(v.y)); }
fn asHalves(c: vec4f) -> vec2u {
  let k = clamp(c, vec4f(-65000.0), vec4f(65000.0));
  return vec2u(pack2x16float(k.xy), pack2x16float(k.zw));
}
// Light as the eye weighs it, in steps of an 8-bit picture: differences are judged in this
fn seen(light: vec3f) -> vec3f { return 255.0 * pow(max(light, vec3f(0.0)), vec3f(1.0 / 2.2)); }
fn luminance(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
`;

/** A frame's light as it was uploaded (floats) into the form it is kept in */
export const KEEP = /* wgsl */ `
${SHARED}
@group(0) @binding(1) var<storage, read> fresh: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> light: array<vec2u>;

@compute @workgroup_size(8, 8)
fn keep(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= film.width || id.y >= film.height) { return; }
  let index = id.y * film.width + id.x;
  light[index] = asHalves(vec4f(fresh[index].rgb, 1.0));
}
`;

/**
 * Where each pixel's point of a surface is in another frame: a step of the search. A pixel holds its best answer so
 * far (x, y in the other frame, and how good it is); a step tries its neighbours' answers moved to it, then moves the
 * best along the other frame's surface towards the point. The last step leaves x, y to a part of a pixel and whether
 * the point was found (1 or 0).
 */
export const MATCH = /* wgsl */ `
${SHARED}
@group(0) @binding(1) var<storage, read> mine: array<vec4f>;
@group(0) @binding(2) var<storage, read> theirs: array<vec4f>;
@group(0) @binding(3) var<storage, read> before: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> after: array<vec4f>;

const NO_FIT = 1e9;

// How the other frame's surface at the pixel nearest q fits the point: how far along it the point is from there (in
// pixels), and that plus how far off it the point is (in pixels of its size there); NO_FIT where the way differs
struct Fit { along: vec2f, score: f32, pixel: vec2f }

// The surface's change over one pixel along an axis, from the nearer of the two neighbours with the same way
fn slope(at: vec2i, axis: vec2i, here: vec4f) -> vec3f {
  let size = vec2i(i32(film.width), i32(film.height));
  let a = at + axis;
  let b = at - axis;
  var best = vec3f(0.0);
  var least = 3e38;
  if (all(a < size)) {
    let n = theirs[u32(a.y) * film.width + u32(a.x)];
    let d = n.xyz - here.xyz;
    if (n.w == here.w) { best = d; least = dot(d, d); }
  }
  if (all(b >= vec2i(0))) {
    let n = theirs[u32(b.y) * film.width + u32(b.x)];
    let d = here.xyz - n.xyz;
    if (n.w == here.w && dot(d, d) < least) { best = d; }
  }
  return best;
}

fn fit(point: vec4f, q: vec2f) -> Fit {
  let size = vec2f(f32(film.width), f32(film.height));
  let pixel = clamp(round(q), vec2f(0.0), size - 1.0);
  let at = vec2i(pixel);
  let there = theirs[u32(at.y) * film.width + u32(at.x)];
  if (there.w != point.w) { return Fit(vec2f(0.0), NO_FIT, pixel); }
  let gx = slope(at, vec2i(1, 0), there);
  let gy = slope(at, vec2i(0, 1), there);
  let r = point.xyz - there.xyz;
  let a = dot(gx, gx);
  let b = dot(gx, gy);
  let c = dot(gy, gy);
  let u = dot(gx, r);
  let v = dot(gy, r);
  let det = a * c - b * b;
  var along = vec2f(0.0);
  if (det > 1e-6 * a * c + 1e-30) { along = vec2f(c * u - b * v, a * v - b * u) / det; }
  let left = r - gx * along.x - gy * along.y;
  let off = length(left) / (sqrt(max(a, c)) + 1e-9);
  return Fit(along, max(abs(along.x), abs(along.y)) + off, pixel);
}

fn answerOf(at: vec2i) -> vec2f {
  if ((film.flags & ${FIRST}u) != 0u) { return vec2f(at); }
  return before[u32(at.y) * film.width + u32(at.x)].xy;
}

@compute @workgroup_size(8, 8)
fn seek(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= film.width || id.y >= film.height) { return; }
  let size = vec2i(i32(film.width), i32(film.height));
  let at = vec2i(id.xy);
  let index = id.y * film.width + id.x;
  let point = mine[index];
  var best = answerOf(at);
  var now = fit(point, best);
  let step = i32(film.step);
  for (var side = 0; side < 4; side++) {
    let along = select(step, -step, (side & 1) == 1);
    let offset = select(vec2i(along, 0), vec2i(0, along), side >= 2);
    let source = at + offset;
    if (any(source < vec2i(0)) || any(source >= size)) { continue; }
    let tried = answerOf(source) - vec2f(offset);
    let f = fit(point, tried);
    if (f.score < now.score) { best = tried; now = f; }
  }
  if (now.score < NO_FIT) {
    let tried = now.pixel + clamp(now.along, vec2f(-32.0), vec2f(32.0));
    let f = fit(point, tried);
    if (f.score < now.score) { best = tried; now = f; }
  }
  if ((film.flags & ${LAST}u) == 0u) {
    after[index] = vec4f(best, now.score, 0.0);
    return;
  }
  let q = now.pixel + clamp(now.along, vec2f(-1.0), vec2f(1.0));
  let found = now.score < 1.5 && max(abs(now.along.x), abs(now.along.y)) <= 0.75 && all(q >= vec2f(0.0)) && all(q <= vec2f(size) - 1.0);
  // (not found: the search in the frame beyond starts where this one ended)
  after[index] = vec4f(select(best, q, found), select(0.0, 1.0, found), 0.0);
}
`;

/** Another frame's light brought to a frame: at each pixel, the light where its point is there (the fourth: found) */
export const BRING = /* wgsl */ `
${SHARED}
@group(0) @binding(1) var<storage, read> answers: array<vec4f>;
@group(0) @binding(2) var<storage, read> light: array<vec2u>;
@group(0) @binding(3) var<storage, read_write> brought: array<vec2u>;

fn lightAt(x: u32, y: u32) -> vec3f { return halves(light[y * film.width + x]).rgb; }

@compute @workgroup_size(8, 8)
fn bring(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= film.width || id.y >= film.height) { return; }
  let index = id.y * film.width + id.x;
  let to = film.layer * film.width * film.height + index;
  let answer = answers[index];
  if (answer.z < 0.5) {
    brought[to] = vec2u(0u);
    return;
  }
  let q = min(answer.xy, vec2f(f32(film.width), f32(film.height)) - 1.001);
  let whole = vec2u(q);
  let part = q - vec2f(whole);
  let value = mix(mix(lightAt(whole.x, whole.y), lightAt(whole.x + 1u, whole.y), part.x), mix(lightAt(whole.x, whole.y + 1u), lightAt(whole.x + 1u, whole.y + 1u), part.x), part.y);
  brought[to] = asHalves(vec4f(value, 1.0));
}
`;

/**
 * What the nearest frames agree on at each pixel: the median of the frame's light and of the NEAR frames' before and
 * after it (the frame's own where one has no match), each colour by itself
 */
export const MIDDLE = /* wgsl */ `
${SHARED}
@group(0) @binding(1) var<storage, read> light: array<vec2u>;
@group(0) @binding(2) var<storage, read> brought: array<vec2u>;
@group(0) @binding(3) var<storage, read_write> middle: array<vec2u>;

@compute @workgroup_size(8, 8)
fn middleOf(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= film.width || id.y >= film.height) { return; }
  let index = id.y * film.width + id.x;
  let own = halves(light[index]).rgb;
  var s: array<vec3f, ${2 * NEAR + 1}>;
  s[0] = own;
  for (var layer = 0u; layer < ${2 * NEAR}u; layer++) {
    var value = own;
    if ((film.has & (1u << layer)) != 0u) {
      let other = halves(brought[layer * film.width * film.height + index]);
      if (other.w > 0.5) { value = other.rgb; }
    }
    s[layer + 1u] = value;
  }
  // The median of five: the third of them in order
  for (var i = 0u; i < 3u; i++) {
    for (var j = i + 1u; j < 5u; j++) {
      let low = min(s[i], s[j]);
      s[j] = max(s[i], s[j]);
      s[i] = low;
    }
  }
  middle[index] = asHalves(vec4f(s[2], 1.0));
}
`;

/**
 * The noise in each square of BLOCK pixels, as seen. At a pixel it is taken from how far the middle one of three
 * frames in a row is from the mean of the other two, in the row that has the least of it: light that changes evenly
 * (a lamp that fades) leaves that as it is, and light that changes at once (a lamp turned on) is not in every row.
 * The square's is the mean of its pixels', counting none for more than two and a half times that mean (the edge of a
 * shadow that moves is few of a square's pixels). -1 where a quarter of the square has no three frames in a row.
 */
export const LEVELS = /* wgsl */ `
${SHARED}
@group(0) @binding(1) var<storage, read> light: array<vec2u>;
@group(0) @binding(2) var<storage, read> brought: array<vec2u>;
@group(0) @binding(3) var<storage, read_write> levels: array<f32>;

// A frame's noise (its standard deviation) over the mean of that least, by the number of rows
const SPREAD = array<f32, ${2 * REACH_MAX}>(0.0, 0.512, 0.754, 1.074, 1.393, 1.715);

// The noise at a pixel (-1: no row there)
fn noiseAt(index: u32) -> f32 {
  // As seen, in the film's order (the frame at REACH_MAX), and which are there
  var shown: array<f32, ${2 * REACH_MAX + 1}>;
  var there: array<bool, ${2 * REACH_MAX + 1}>;
  shown[${REACH_MAX}] = luminance(seen(halves(light[index]).rgb));
  there[${REACH_MAX}] = true;
  for (var layer = 0u; layer < ${2 * REACH_MAX}u; layer++) {
    if ((film.has & (1u << layer)) == 0u) { continue; }
    let other = halves(brought[layer * film.width * film.height + index]);
    if (other.w < 0.5) { continue; }
    let k = i32(layer / 2u) + 1;
    let at = u32(${REACH_MAX} + select(-k, k, (layer & 1u) == 1u));
    shown[at] = luminance(seen(other.rgb));
    there[at] = true;
  }
  var least = 3e38;
  var rows = 0u;
  for (var i = 1u; i < ${2 * REACH_MAX}u; i++) {
    if (there[i - 1u] && there[i] && there[i + 1u]) {
      least = min(least, abs(shown[i - 1u] - 2.0 * shown[i] + shown[i + 1u]));
      rows++;
    }
  }
  return select(-1.0, SPREAD[rows] * least, rows > 0u);
}

@compute @workgroup_size(8, 8)
fn levelsOf(@builtin(global_invocation_id) id: vec3u) {
  let across = (film.width + ${BLOCK - 1}u) / ${BLOCK}u;
  let down = (film.height + ${BLOCK - 1}u) / ${BLOCK}u;
  if (id.x >= across || id.y >= down) { return; }
  let x1 = min((id.x + 1u) * ${BLOCK}u, film.width);
  let y1 = min((id.y + 1u) * ${BLOCK}u, film.height);
  // Twice over the square: the mean, then the mean with no pixel counted for more than two and a half times it
  var most = 3e38;
  var mean = 0.0;
  var count = 0.0;
  for (var round = 0u; round < 2u; round++) {
    var sum = 0.0;
    count = 0.0;
    for (var y = id.y * ${BLOCK}u; y < y1; y++) {
      for (var x = id.x * ${BLOCK}u; x < x1; x++) {
        let noise = noiseAt(y * film.width + x);
        if (noise < 0.0) { continue; }
        sum += min(noise, most);
        count += 1.0;
      }
    }
    mean = sum / max(count, 1.0);
    most = 2.5 * mean;
  }
  levels[id.y * across + id.x] = select(mean, -1.0, count < 0.25 * f32((x1 - id.x * ${BLOCK}u) * (y1 - id.y * ${BLOCK}u)));
}
`;

/** The median of the squares' noise, left after them (0 where no square has one): no square's counts for more than twice it */
export const MEDIAN = /* wgsl */ `
${SHARED}
@group(0) @binding(1) var<storage, read_write> levels: array<f32>;

@compute @workgroup_size(64)
fn medianOf(@builtin(global_invocation_id) id: vec3u) {
  let count = ((film.width + ${BLOCK - 1}u) / ${BLOCK}u) * ((film.height + ${BLOCK - 1}u) / ${BLOCK}u);
  if (id.x >= count) { return; }
  let own = levels[id.x];
  var below = 0u;
  var valid = 0u;
  for (var i = 0u; i < count; i++) {
    let other = levels[i];
    if (other < 0.0) { continue; }
    valid++;
    if (other < own || (other == own && i < id.x)) { below++; }
  }
  if (valid == 0u && id.x == 0u) { levels[count] = 0.0; }
  if (own >= 0.0 && below == valid / 2u) { levels[count] = own; }
}
`;

/**
 * The frame's light with that of the frames around it: the mean of those that are no further from the middle, as seen
 * over the 5 × 5 pixels around, than noise puts them, where the frame itself is no further from it. The frames k
 * before and k after count together, as their mean, or not at all: what changes evenly from frame to frame then
 * stays as the frame itself has it. Where a film's end leaves one of the two, it counts alone. The fourth: the
 * frames that counted.
 */
export const JOIN = /* wgsl */ `
${SHARED}
@group(0) @binding(1) var<storage, read> light: array<vec2u>;
@group(0) @binding(2) var<storage, read> brought: array<vec2u>;
@group(0) @binding(3) var<storage, read> middle: array<vec2u>;
@group(0) @binding(4) var<storage, read> levels: array<f32>;
@group(0) @binding(5) var<storage, read_write> joined: array<vec4f>;

// The noise at a pixel: between the squares' own, each at its middle (the median of all for a square that has none)
fn levelAt(at: vec2u) -> f32 {
  let across = (film.width + ${BLOCK - 1}u) / ${BLOCK}u;
  let down = (film.height + ${BLOCK - 1}u) / ${BLOCK}u;
  let median = levels[across * down];
  let p = clamp((vec2f(at) + 0.5) / ${BLOCK}.0 - 0.5, vec2f(0.0), vec2f(f32(across), f32(down)) - 1.0);
  let whole = vec2u(p);
  let next = min(whole + 1u, vec2u(across, down) - 1u);
  let part = p - vec2f(whole);
  var corners = vec4f(levels[whole.y * across + whole.x], levels[whole.y * across + next.x], levels[next.y * across + whole.x], levels[next.y * across + next.x]);
  corners = min(select(corners, vec4f(median), corners < vec4f(0.0)), vec4f(2.0 * median));
  return clamp(mix(mix(corners.x, corners.y, part.x), mix(corners.z, corners.w, part.x), part.y), film.least, film.most);
}

fn counts(apart: f32) -> f32 {
  let t = clamp((film.k2 - apart) / (film.k2 - film.k1), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

// The light of the frames k + 1 before and after at a pixel: their sum and how many (0: one that is there has no match)
fn pairAt(k: u32, tap: u32) -> vec4f {
  let pixels = film.width * film.height;
  var sum = vec4f(0.0);
  for (var side = 0u; side < 2u; side++) {
    let layer = 2u * k + side;
    if ((film.has & (1u << layer)) == 0u) { continue; }
    let there = halves(brought[layer * pixels + tap]);
    if (there.w < 0.5) { return vec4f(0.0); }
    sum += vec4f(there.rgb, 1.0);
  }
  return sum;
}

@compute @workgroup_size(8, 8)
fn join(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= film.width || id.y >= film.height) { return; }
  let index = id.y * film.width + id.x;
  let level = levelAt(id.xy);
  // Over the pixels around: how far the frame, and each pair of frames, is from the middle
  var own = 0.0;
  var all = 0.0;
  var apart: array<f32, ${REACH_MAX}>;
  var taps: array<f32, ${REACH_MAX}>;
  for (var dy = -2; dy <= 2; dy++) {
    for (var dx = -2; dx <= 2; dx++) {
      let at = vec2i(id.xy) + vec2i(dx, dy);
      if (any(at < vec2i(0)) || at.x >= i32(film.width) || at.y >= i32(film.height)) { continue; }
      let tap = u32(at.y) * film.width + u32(at.x);
      let mid = seen(halves(middle[tap]).rgb);
      let d = seen(halves(light[tap]).rgb) - mid;
      own += dot(d, d) / 3.0;
      all += 1.0;
      for (var k = 0u; k < ${REACH_MAX}u; k++) {
        let pair = pairAt(k, tap);
        if (pair.w < 0.5) { continue; }
        let e = seen(pair.rgb / pair.w) - mid;
        apart[k] += dot(e, e) / 3.0;
        taps[k] += 1.0;
      }
    }
  }
  // Where the frame itself is far from the middle, twice as far as another frame may be, something changes there, and
  // how is not known (a shadow that comes while a lamp is turned on): the frame stays as it is
  let agrees = counts(0.5 * sqrt(own / all) / level);
  var sum = halves(light[index]).rgb;
  var weight = 1.0;
  var counted = 1.0;
  for (var k = 0u; k < ${REACH_MAX}u; k++) {
    let pair = pairAt(k, index);
    if (pair.w < 0.5 || taps[k] < 0.5) { continue; }
    // (the mean of two has their noise over the square root of two)
    let w = agrees * counts(sqrt(apart[k] / taps[k]) * sqrt(pair.w) / level) * film.weights[k];
    sum += w * pair.rgb;
    weight += w * pair.w;
    counted += select(0.0, pair.w, w > 0.5 * film.weights[k]);
  }
  joined[index] = vec4f(sum / weight, counted);
}
`;
