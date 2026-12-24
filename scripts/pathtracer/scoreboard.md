# Scoreboard

How our path tracer stands, topic by topic, and what was tried and not kept. Written by hand from
`out/measure.json` (`measure.ts`) and `out/bench.json` (`bench.ts`). Beside it: three-gpu-pathtracer 0.0.31 (TGP),
MuTracer 0.4.0 (MU), Mitsuba 3, the CPU reference (`cpu.ts`) and Blender 5.3.0's Cycles.

- Machine: an M2 Max; Chromium 159.0.8154.6 (headless, Metal), WebKit 27.2 (Playwright).
- When the parts were measured. 2026-12-17: the shader against TypeScript, the same bits, the cache of light, the
  pool of paths, the bench's time for a sample. 2026-12-16: caustics. 2026-12-15: Khronos' models. 2026-12-13 and
  14: the tables beside TGP and MU and the denoiser's. A part whose numbers are older than the code says so.
- MuTracer is no longer measured: its numbers here are from 2026-12-13 (commit ad7ccace) and stay as they were.
- `cache: false` is the exact renderer, which is what this file measures wherever it does not name the cache.
- How long things are measured: TGP's long renders are made once for a scene and its settings and kept
  (`out/ref`); the long references are 1,024 samples at 1280×720 unless a part names another; a check or a search
  for a cause uses 512 samples or fewer at 640×360 and medians over blocks; a timing run takes only the samples it
  needs to time one. Where a renderer's short render is the start of its long one (TGP takes no seed), it is held
  against the rest of the long render.

## Where ours stands

- **Exact.** Within 0.03% of Mitsuba on the seven scenes that have a reference (drawn as Mitsuba draws surfaces); a
  white furnace of every kind of surface, glass among them, within 0.02% of the sky; within 0.3% a block of
  Blender's Cycles on diffuse and metal surfaces, lights, textures and BLEND ("Accuracy" has where the two differ,
  and why).
- **The same bits** run to run and however the work is cut up, stopped and gone on; the seed is an argument. Runs
  on the default limits with no optional feature and no dependency.
- **Ahead of TGP in time to a given error** where it was measured: the Cornell box and Sponza (0.20 and 0.16 of
  TGP's, 2026-12-21), the three held-out scenes (0.28, 0.26 and 0.19), the scenes with the layered materials. The
  tables of the error at other sample counts and under lights and the sky are of 2026-12-13 and 14; ours has
  become faster since.
- **Caustics** are drawn where TGP and Cycles have bright dots or nothing: under small lamps, lights without a
  size, the sun and a sky's sun, seen directly, through glass and water, in a mirror, in fog, and with the colours
  of dispersive glass ("Caustics" has every such scene against a long reference). They cost time: 23.7 to 35.4 ms a
  sample in the bench's five such scenes, 4.30 to 27.4 ms in the others. Under a lamp that the paths from the eye
  find often, the render keeps the light's kernel only where its first 8 samples say that it pays: the choice is
  the one two seeds' errors call for in twelve of the fourteen scenes measured, three of them held out; in the
  other two the kernel goes where it would leave 1.1 and 1.2 times less error ("Where the render chooses whether
  the light's kernel stays").
- **Two things blur light**: the photons' radius, which shrinks to nothing with the samples, and the cache of
  light, which the render keeps only where it pays (16 samples decide; `cache: false` for none). The README's "What
  an image may change" has the rule.
- **Drawn, none refused**: all 157 of Khronos' glTF sample models. Not drawn: points and lines, retroreflection.
- **Behind**: a large scene is ready later (Sponza 1.2 to 1.3 s; TGP's 610 to 620 ms, MU's 130 to 140 ms).
- **Not known**: how it runs on a phone (no real device has drawn it; WebKit on the Mac is the check) or on another
  GPU; time to an error beside TGP as the renderer is now under lights and the sky and at other sample counts
  (those tables are older than the three kernels and the caustics; the Cornell box, Sponza, the held-out scenes
  and the layered materials are of 2026-12-21); GPU memory beside TGP and MU with the pool of paths.

## Accuracy

### Against Mitsuba 3 and the CPU reference

`measure.ts accuracy`. 256×256, at most 64 bounces, surfaces drawn as Mitsuba draws them (`surface: 'mitsuba'`) on
the scenes that have a reference and on the textured Cornell box, as the renderer draws by default on the last two.
Ours: 16 seeds of 512 samples; the error bar is the spread of the seeds together with Mitsuba's own error, which is
taken from its two renders (4,096 and 16,384 samples).

| Scene | Mean | Against Mitsuba | Mitsuba against itself (4,096, other seed) | Blocks off | Against the CPU reference, same seed, 64 samples | Dropped, cut off |
|---|---|---|---|---|---|---|
| Cornell box | 0.41856 | −0.0024% (0.6 errors) | +0.005% | 0 of 256 | 11 pixels differ, mean −0.00006% | 0, 0 |
| White furnace, diffuse | 0.999979 | −0.0002% (0.4 errors) | −0.0008% | 0 | 4 pixels, −0.0001% | 0, 0 |
| White furnace, rough metal | 0.94476 | +0.00006% (0.1 errors) | −0.002% | 0 | 11 pixels, −0.00005% | 0, 0 |
| Rough metal, lit | 0.26639 | +0.0035% (0.7 errors) | +0.007% | 0 | 1 pixel, −0.00006% | 0, 0 |
| Rough glass, lit | 0.26814 | −0.0083% (0.8 errors) | +0.026% | 0 | not drawn | 0, 0 |
| Rough metal under a picture of the sky | 1.43047 | +0.0004% (0.1 errors) | +0.008% | 1 (ours 1.9859 against 1.9828, 3.7 errors: a block of the floor beside the ball, where Mitsuba's two renders are 0.11% apart) | not drawn | 0, 0 |
| Rough metal under a point, a spot and a directional light | 0.54960 | +0.017% (1.9 errors) | +0.017% | 0 | not drawn | 0, 0 |
| Cornell box with textures | 0.36131 | no reference | | | 16 pixels, −0.00004% | 0, 0 |
| Cornell box with maps and the shiny layer (`materials`) | 0.43668 | no reference | | | 471 pixels, +0.0014% | 0, 0 |
| White furnace, every kind of surface | 1.00012 | no reference; the sky is 1 | | | not drawn (glass) | 0, 0 |

- All means are inside ±0.1%, and nearer to Mitsuba than Mitsuba's second render is, or as near (the lights
  without a size).
- Blocks: the image in 16×16 blocks of 16×16 pixels. A block is off when its mean is further from Mitsuba's than 3.6
  errors (what 3 errors are with a spread known from 16 seeds) and than 0.1% of the value.
- Against the CPU reference: the same seed gives the same samples, so the images are compared pixel by pixel
  (65,536 pixels; "differ" is more than 0.1% of the larger of the value and 1). The few that differ are paths that
  32-bit and 64-bit arithmetic send two ways at an edge.
- Drawn as Mitsuba draws it, the diffuse furnace is 0.99997 and not 1, here and in Mitsuba (0.99992 at the sphere's
  face): where the direction sampled about the smoothed normal falls below the real surface of a triangle the path
  ends. The rough-metal furnace is 0.915 at the sphere's face in both: the light lost between microfacets. As the
  renderer draws by default both are 1 (`pathtracer.test.ts`, and the furnace of every kind of surface).
- Textures and cutouts have no Mitsuba reference. They are checked against the CPU reference (above and below)
  and, on Sponza, against TGP (means 0.01% apart).

### The shader against TypeScript

`measure.ts probe` (Chromium; the ten scenes of the table above), 2026-12-17.

| Check | Result | Limit |
|---|---|---|
| Random numbers, 4,096 cases | 0 differ | 0 |
| BSDF value and density, 4,096 cases: a third glass, half with a tinted layer, a third under a clear coat, a quarter with sheen, a sixth with two α | within 4e-4 | 1e-3 |
| The sky as a picture, 4,096 directions: the direction picked, its density, the radiance | within 4e-7, 4e-7 and 5e-6 | 1e-4 |
| Lights without a size, 4,096 points: the direction to the light, what arrives | within 2e-7 and 2e-4 | 1e-3 |
| The thin film, 4,096 cases: what it makes the surface reflect head-on | within 7e-6 | 1e-3 |
| First hit, 65,536 pixels (with cutouts in the textured scene) | same triangle in all, or in all but one; all but three in the furnace of every kind of surface | 99.9% |
| Rays aimed at the edges and corners that the triangles of a bumpy sheet share, 262,144 | 0 get through | 0 |
| One whole sample of every pixel (not the scenes with glass, a picture of the sky or lights without a size) | 0 to 4 pixels of 65,536 differ by more than 1e-4; 99 on `materials` | under 1% |

- The triangle test: the corners are seen along the ray (Woop et al. 2013), and the side of an edge is told from
  its two corners alone, put in one order before anything is multiplied, for a ray within a millionth of an edge
  (`NEAR_EDGE`): the two triangles get the same number with the other sign, whatever the compiler does with the
  products. A ray between two triangles is about one in ten million of a render's; it would show as bright dots
  where a wall has much more light behind it than before it.
- The rectangles of light keep their own test: a ray along a rectangle's diagonal can miss it, which loses one
  part in ten million of its light and lets nothing through.

### Against Blender's Cycles

`measure.ts cycles` (Blender 5.3.0, Cycles on Metal; `cycles.py`). A third reference beside Mitsuba and
three-gpu-pathtracer, and the only one that reads the scenes from a glTF file with an importer of its own: three.js's
exporter writes the scenes built in the page, Sponza is a file already. 640×360, 1,024 samples, two seeds of each
renderer; Cycles with 12 bounces, ours with 13 surfaces (the same paths), nothing in Cycles that trades exactness
for speed (no adaptive sampling, clamping or blurring of glossy paths, a box filter, point and spot lights
without a size, the sun's disc 0.53° across in both). In blocks of 40×40 pixels: the noise of a block's mean is
taken from how far each renderer's two seeds are apart, and "beyond noise" is what is left of the blocks'
root-mean-square difference after it.

| Scene | Cycles over ours, whole image | Blocks: difference (rms) | of it noise | beyond noise | Worst block |
|---|---|---|---|---|---|
| Open room (one-sided walls, a rectangle light, an emitting panel, a metal ball) | −0.00% | 0.03% | 0.03% | 0.00% | within noise |
| Dark rooms (diffuse, light through doorways) | −0.02% | 0.82% | 0.88% | 0.00% | within noise |
| Metal balls, smooth to rough | −0.08% | 0.16% | 0.06% | 0.15% | −0.5% |
| Field of instances (diffuse) | −0.12% | 0.24% | 0.02% | 0.24% | −0.5% |
| Panes that are partly there (BLEND) | −0.06% | 0.22% | 0.02% | 0.22% | +0.6% |
| Textured panels (placed, turned, repeated) | +0.03% | 0.30% | 0.02% | 0.30% | +1.4% |
| Sky balls (a picture of the sky with a sun) | −0.35% | 0.74% | 0.19% | 0.71% | −0.9% |
| Lamp balls (a point, a spot, a directional light) | +0.25% | 1.13% | 0.52% | 1.01% | +3.4% |
| Shiny balls (the dielectric's layer) | +0.04% | 1.28% | 0.02% | 1.28% | +2.6% |
| Layer balls (specular factor and colour) | −0.30% | 0.84% | 0.02% | 0.84% | −6.2% |
| Coat balls | +0.03% | 0.99% | 0.04% | 0.99% | +6.2% |
| Glass balls | +0.47% | 1.27% | 0.05% | 1.27% | +10.2% |
| Film balls (iridescence) | −0.18% | 2.23% | 0.02% | 2.23% | −10.2% |
| Brushed balls (anisotropy) | −0.23% | 2.94% | 0.06% | 2.94% | −15.1% |
| Sheen balls | +0.39% | 8.04% | 0.04% | 8.04% | +58% |
| Sponza, colour textures on diffuse surfaces only | −0.06% | 1.45% | 0.55% | 1.34% | −4.2% |
| Sponza without its normal textures | +0.47% | 4.08% | 0.55% | 4.04% | +11.6% |
| Sponza without the shiny layer | −0.32% | 5.49% | 0.60% | 5.45% | −16.1% |
| Sponza with its maps | +0.10% | 3.34% | 0.58% | 3.29% | −12.6% |

- **Agree** (within 0.3% a block, or within noise): diffuse and metal surfaces, light through many bounces,
  emitting surfaces, the rectangle light, one-sided surfaces, BLEND, textures and where they are placed, the sky as
  one colour.
- **Sponza.** The image mean says little: most of it is the sky seen through the roof. The dark blocks at 256
  samples have a noise of several percent, and under it two differences that are real and meant, with opposite
  signs:
  - Normal textures: where the texture's normal faces away from the ray, or sends the path under the true surface,
    Cycles ends the path. Ours mirrors it in the true surface, so that no light is lost. Cycles is darker by up to
    16% of a block. With ours set to end those paths too (`--ours={"surface":"mitsuba"}` on the scene without the
    shiny layer) the difference beyond noise falls from 5.5% to 1.9%.
  - The shiny layer of what is not metal: glTF gives its reflection by Schlick's formula from 4% head-on; Cycles
    uses Fresnel's own for the index 1.5, which reflects more at slanted angles. On the shiny balls that is a ring
    at each ball's rim (up to +2.6% a block). In Sponza, lit by bounces only, it adds up to +12% of a block.

  With diffuse surfaces only the two renderers agree within 1.4% a block, without a pattern.
- **Where the two mean different things**, not chased: sheen (Cycles has a fibre model of its own, glTF Charlie's
  distribution), iridescence (Cycles's thin film is a formula of its own), anisotropy (the highlights have
  another shape; which side of the import that comes from was not looked into), the clear coat's and the specular
  layer's Fresnel (as the shiny layer above). glTF is the reference for what a material means, and three.js and
  three-gpu-pathtracer read it the same way.
- **Open: rough glass.** Glass of roughness 0.5 and 0.8 is up to 10% brighter in Cycles, the ball and the floor
  beside it. Both keep all light (ours within 0.02% in the white furnace), so they differ in where the light lost
  between facets is put back. The lead: Cycles follows the light from facet to facet (a random walk over the
  microfacets), so it may be the nearer one.
- **What `cycles.py` sets right in Cycles or its importer**, each seen as a difference first: lights without units
  (three.js's 1 is the importer's unitless mode, not its watts); a spot's fade (the importer sets it from the
  angles' ratio, glTF fades between their cosines); a one-sided surface is not there from behind (Cycles draws both
  sides); glass without a thickness is a thin wall (the importer leaves it solid); a solid's absorption
  (glTF: the colour after the distance; the importer's numbers mean another curve, which left red glass pale);
  colour textures of 8 bits (Cycles mixes neighbours before taking the colour out of its sRGB coding, which
  darkened the board texture by 3.4%; they go in decoded). And what three.js's exporter leaves out: a surface with
  its back side only (the triangles are turned), the point a texture turns about (goes into the offset), rectangle
  lights (passed beside the file). A point light's range is not in the comparison (no scene here uses one).
- With the three kernels the sky balls, the lamp balls, the glass balls, the open room, the panes, the dark rooms,
  the field of instances and Sponza with its maps and with diffuse surfaces were compared again: the numbers of the
  table to 0.01 point.
- Not compared: the caustic scenes (Cycles finds those paths from the eye only).

Pictures (ours, Cycles, where they differ by block: red where Cycles is brighter, full colour at 20%):
`out/show/cycles/`.

## Speed

### Time for a sample

`bench.ts`: one page kept open; 1,280×720; 13 surfaces, 17 for the glass balls and the dark rooms; roulette from the
second bounce; `cache: false`; caustics as the default has them; median of 3 runs of 16 samples (the three Sponzas) or
32. ms a sample (`out/bench.json`, 2026-12-23):

| Scene | ms a sample |
|---|---|
| Sponza with its maps (`sponza_maps`) | 20.0 |
| Sponza, plain surfaces (`sponza`) | 27.2 |
| Sponza under a white picture of the sky (`sponza_sky`) | 27.4 |
| The glass balls (`glass_balls`) | 15.8 |
| Caustics: a small lamp (`caustic_small`) | 23.7 |
| Caustics: the sun (`caustic_sun`) | 29.3 |
| The lamp balls (`lamp_balls`) | 31.2 |
| The sky balls (`sky_balls`) | 35.4 |
| The shiny balls (`shiny_balls`) | 8.57 |
| The coat balls (`coat_balls`) | 9.93 |
| The open room (`open_room`) | 9.43 |
| Panes that are partly there (`blend_panes`) | 8.38 |
| The textured panels (`board_panels`) | 4.30 |
| Caustics: water over the floor (`caustic_water`) | 29.7 |
| Dark rooms (held out) (`held_dark`) | 14.2 |
| Field of instances (held out) (`held_field`) | 8.28 |

- The two held-out scenes are shown and are not in the mean a change is chosen by: a change is judged by the
  bench's mean over the other fourteen.
- The five scenes with lamps behind glass or mirrors (the three caustics scenes, the lamp balls, the sky balls)
  include the light's paths and the photons ("Caustics" has what those cost). Each of their samples is a step of its
  own, whose paths are kept in a line ("The pool of paths"): without the line, in the same session, the small lamp
  26.9 ms, the sun 32.3, the lamp balls 33.1, the sky balls 38.1, the water 36.7.
- `out/bench.json` also keeps each scene with `--cache` and with `--cache=auto`. "The cache of light" has what the
  cache gives at 16 to 256 samples.
- From one session to another the bench's times spread by ±2%.

### A new page's first picture, and a scene made ready

- The wait for a new page's first two samples, the kernels' compiling with them: "The pool of paths" below has it
  (59 ms to 372 ms). With the cache or with 'auto' the first picture comes 5 to 17 ms later.
- Sponza with its maps (262,267 triangles) is ready after 1.2 to 1.3 s in the page: 0.4 s to take it from
  three.js, 0.8 s to make it ready (1.5 s with the builder before this one). Measured 2026-12-23, 4 runs.
- A mesh's tree, in node on one thread: Sponza as one mesh 0.5 to 0.6 s (1.4 to 2.4 s before); a regular sheet of
  2,775,556 triangles 3.8 to 4.4 s (9.6 to 13.3 s); 1,597,952 triangles of a town 4.6 s (13.4 s). The same tree bit
  for bit as the builder before: 120 kinds of boxes and meshes, and these three.
- The whole of making a scene ready, in node: 2,784,002 triangles as one mesh, two thirds of them a mirror's or
  glass, with a sky picture and a sun, 7.6 s (21.2 s before the links were gathered into balls as they are now;
  the same tables and tree). A line of the shell's `render` for a scene like it (2,784,024 triangles, 960×540, 96
  samples, denoised) takes 13.3 s from start to its PNG (22.5 s before; the same picture).
- A small scene (a few thousand triangles, glass, a sky picture 1,024 wide) is ready 0.4 s after its upload starts
  in `render`'s page, where the worker and its code are new each time; the same scene again in one worker takes
  0.12 s. The two tables of lost light take 0.1 s each (0.17 to 0.22 s before), the sky picture's table grows with
  its pixels (2,048 wide: 0.3 s more).
- A line of the shell's `render` for such a small scene (960×540, 96 samples, denoised) takes 3.0 s (3.6 s while
  the page's answer waited for the page inspection's reading: 0.56 s then, 5 ms now). Of the 3.0 s, by marks of the
  clock through four lines (2026-12-23): the app's side before the page 0.02 s (0.23 s in the first line of a
  session: the scene's reader and the sky), the page's start 0.05 to 0.15 s, the renderer made and the scene taken
  0.09 s, the scene made ready 0.38 s, the kernels and the first sample 0.15 s, the other 95 samples 1.6 to 2.1 s,
  the picture read and the guides 0.08 s, the denoiser 0.15 s, the picture shown and its PNG 0.03 s.
- At the default size (1,280×960) such a line takes 3.8 to 5.2 s with the default's 64 samples, 11.0 to 14.1 s with
  256 (the samples nine tenths of it) and 40 to 53 s with 1,024 (a glass and a chrome ball under the day's sky, by
  day and at evening, denoised). From the picture at 1,024 samples, the one at 64 has 2.3% to 2.8% of its pixels
  over 2 of 255 and 0.06% to 0.08% over 10; the one at 256 has 1.2% and 0.03% to 0.04%. What is seen of it is grain
  inside the clear glass.

### Where the time goes

- Time follows the nodes visited: about 5 G nodes a second on Sponza, 77 nodes a camera ray. Doubling the nearest
  hit's walk doubles the render. A shadow ray to a lamp costs about as many nodes as the ray before it: without
  those rays the ball scenes take half the time. The walk for the ways to a light is a fifth to a third of the
  time where the scene has lamps to look for.
- It is not memory: nodes padded to 64 bytes cost 1% to 2.5%.
- **The threads of a group wait for each other**: a group runs as long as its longest ray. Nodes visited over the
  group's longest × 64: 0.90 for camera rays in Sponza, 0.56 and 0.48 for the first and second bounce; 0.80, 0.41
  and 0.16 on the glass balls. Leaving out every second thread saves 18%, every second group 50%. Up to half the
  time is waiting, on any GPU that runs threads in groups. In the three kernels of the eye's paths a step of one
  sample gets a part back by passing along a line of the slots with work ("The pool of paths"); nothing tried gets
  it back where nearly every slot has work ("Tried and not kept").
- **By kernel** (a copy of the renderer with GPU timestamps around every pass, 32 samples, 2026-12-22): the GPU is
  busy 96% of the time a sample takes. Without the light's kernel, the walk to the nearest hit takes 30% to 76% of
  it (Sponza with its maps 76%, the textured panels 31%), the surface 21% to 47%, the walk for the ways to a light
  1% to 29%, the pass that plans the pool's work 0.5% to 2.4%. The light's kernel took 46% to 75% of a sample in
  the scenes where it works (20.9 to 34.3 ms of 42 to 54).
- **The light's kernel waited four fifths of its time**: with the 64 threads of a group all following one path
  (timing only) it took 4.1 to 7.5 ms, not 20.9 to 34.3. Its paths came from one sequence, whose neighbours in
  number go anywhere. Aimed group by group ("Caustics": where a path is aimed) the kernel takes about half the
  time, and a sample 18% to 36% less in the bench's five such scenes, 27% less over sixteen scenes of caustics,
  for the same error (within 2% in fifteen of them at 16, 64 and 256 samples; the sixteenth, `caustic_large`,
  moves with single bright dots: 0.98 to 3.9 times at 16 samples over six seeds, the median 1.00). What is left:
  a kernel whose paths end at the first rough surface would take 3.2 to 12.7 ms of the 11 to 22, the rest being
  the path after the links and its joins to the eye, which differ from thread to thread; one point on the lamp for
  a group changes nothing.
- One scene's time moves by 10% to 17% with changes that do no other work: the Metal compiler's choices, not ours.
  Each scene has its own kernels (the features it uses), so one scene's few percent say little.
- The triangle test lets no ray through between two triangles and costs 3.5% of the time: taken for what it
  keeps out, not for speed ("The shader against TypeScript" has the count).
- The hot loops have a constant bound (the walks through the trees, the searches in the lights' tables). Chrome
  adds a counter of its own to a loop it cannot prove finite, and that was reported to cost a kernel like ours a
  factor of three on Direct3D with an NVIDIA GPU (pmndrs' WebGPU path tracer, 2026); not measured by us.
- Every number here is of one Apple GPU. Groups of 16, 64 and 256 threads give the same bits, so the size is safe
  anywhere; whether another size wins elsewhere is not known.

## Error at a given time, beside TGP and MuTracer

Seconds × relMSE × 1,000 for one render is the number a change of the image is judged by (lower is better).

Most tables of this part were measured 2026-12-13 and 14, with one path for every pixel and before the work on
speed and on caustics. Ours takes less time a sample now ("Speed") and the error of a sample is what it was (but
under a picture of the sky), so ours' times and products there are too high. A table that is later says so.
`measure.ts` writes each of them again as it is laid out here.

### Cornell box and Sponza

`measure.ts efficiency`, times as medians of 3. Cornell box: 256×256, 32 bounces, 1,024 samples, against Mitsuba.
Sponza: 1280×720, 8 bounces, 64 samples, ours against TGP's 1,024 samples and TGP against ours. Ours with Russian
roulette from the second bounce, as TGP has it. Measured 2026-12-21. Time × relMSE (time, relMSE):

| | Cornell box | Sponza |
|---|---|---|
| TGP | 2.56 (3.7 s, 0.00070) | 2.90 (5.8 s, 0.00050) |
| **Ours** | 0.51 (1.5 s, 0.00034) | 0.46 (1.0 s, 0.00044) |
| Ours, independent random numbers | 0.99 | 1.00 |
| Ours, no roulette (every path to the last bounce) | 0.91 | 1.36 |
| Ours, each object an instance with its own tree | 0.51 | 1.73 |

### Held-out scenes: measured, never used to choose a change

Three scenes that stress what the Cornell box and Sponza do not (`trial/src/held-out.js`). No change is made, kept
or dropped because of a number here. 1280×720, 64 samples, times as medians of 3 (MU: of 2), `measure.ts heldOut`.
Four more (the lit room, the desk, the corridor and the bath) are measured only for the choice of the light's
kernel ("Where the render chooses whether the light's kernel stays").

- Dark rooms: two closed rooms and a doorway, one small light in the far room, the camera in the near one; 16
  bounces. Everything seen is lit by light that bounced several times.
- Metal balls: 15 metal balls from nearly smooth to rough on a metal floor, a lamp and a dim sky; 8 bounces.
- Field: 1,000 balls (352,000 triangles) on a plane under a white sky, some of them metal; 8 bounces.
- Lit room: a closed room under a 70 cm panel on its ceiling, a glass vase and a polished metal bowl on a table, a
  mirror on the wall; 12 bounces. Its setup was fixed before a picture of it was drawn.
- Desk: a desk at night under a 25 cm by 8 cm lamp, a ball and a block of glass and a steel rule on it; 12 bounces.
- Corridor: a closed corridor under a 50 cm panel, a picture behind a pane of glass and a glass ornament; 12
  bounces.
- Bath: a closed room of tiles under a 40 cm panel, a tub of rippled water with a metal tap; 12 bounces.
  The setup of these three and the choice's rule were fixed before a picture of them was drawn.

Each renderer is held against its own render of 1,024 samples (ours: with another seed), so the number is noise
alone: there is no reference from outside for these scenes, and a reference from another renderer would count as
error what the renderers draw differently. TGP and MU take no seed and their 64 samples are the first 64 of their
long render (two renders give the same bits). TGP is held against the other 960 samples of its long render. MU's
numbers are scaled by 17/15, which is too low where a scene has fireflies, as the dark rooms and the metal balls
have; its row for the dark rooms is of an easier scene (the lamp shining one way) and is not comparable.

Time × relMSE (time, relMSE); ours and TGP measured 2026-12-21, MU 2026-12-13:

| | Dark rooms | Metal balls | Field |
|---|---|---|---|
| TGP | 81.3 (3.3 s, 0.0247) | 52.5 (2.4 s, 0.0215) | 4.1 (2.2 s, 0.0019) |
| MU | 78.4 (6.4 s, 0.0123) | 54.4 (4.8 s, 0.0114) | 13.5 (5.9 s, 0.0023) |
| **Ours** | 22.8 (0.85 s, 0.0268) | 13.8 (1.17 s, 0.0118) | 0.78 (0.49 s, 0.0016) |
| Ours, independent random numbers | 21.4 | 16.3 | 1.57 |
| Ours, each object an instance | 42.9 | 19.0 | 1.26 |
| Ours, no roulette | 24.3 | 12.7 | 0.43 |

- **On the metal balls the render goes on without the light's kernel** after 8 samples ("Where the render chooses
  whether the light's kernel stays"): their smooth balls are links, and a sample takes 31.1 ms with the kernel
  and 11.0 ms without (38.6 with it when the rest of this was measured). Told to keep it (`caustics: true`) the
  product is 22.0 (2.5 s, 0.0089); with `caustics: false` 8.6 (0.71 s, 0.0121).
- **Roulette from the second bounce is worse than no roulette on two**: by 9% on the metal balls and by 82% on the
  field (0.78 against 0.43), where most paths leave for the sky after a bounce or two and ending the others early
  saves little time for the noise it adds; on the dark rooms it is 6% better. It is better on the Cornell box and
  Sponza. Where the roulette starts is an option (`rrStart`) that every caller gives: the app's shots start at 3
  (`shot.ts`), the measuring page at 8 where a run names none, and the rows called "ours" at 2 because TGP does.
- The Sobol' sequence is better on the metal balls and the field (by 15% and 50%) and 7% worse on the dark rooms,
  a scene whose error is a few very bright pixels.
- One tree is better on all three (by 47%, 28% and 38%).
- The metal balls are not held out for the choice of the light's kernel: its first form was seen to go wrong on
  them ("Tried and not kept"). Nor is the lit room: the form of 2026-12-21 failed it, and how a pixel is weighed
  was then changed on it. The desk, the corridor and the bath had no part in the rule and are its held-out check.

How far the long renders are apart (ours against TGP's):

| | Dark rooms | Metal balls | Field |
|---|---|---|---|
| Mean | +0.02% | −0.24% | +0.02% |
| relMSE | 0.0023 | 0.0014 | 0.0002 |

On the metal balls, in 80×80 blocks, ours is 0 to 1.1% darker, most on the roughest balls.

### Sponza: 1280×720, at most 8 bounces

262,267 triangles, 25 color textures. Drawn alike by all three (`sponza_base` in `trial/src/runner.js`): the white
sky only, and of each material its color, its color texture and its alpha cutoff, on a diffuse surface
(`measure.ts sponza`).

| | Ours, no roulette | Ours, roulette from bounce 2 | TGP | MU |
|---|---|---|---|---|
| Time for a sample, median of 5, ms | 129 | 34 | 96 | 414 |
| Peak GPU memory, MiB | 203 | 203 | 450 | 253 |
| 64 samples: time, ms | 8,270 | 2,180 | 6,060 | 27,170 |
| 64 samples: relMSE against the other's 1,024 samples | 0.00030 | 0.00044 | 0.00050 | 0.00144 |
| Time × relMSE (lower is better) | 2.5 | 0.96 | 3.0 | 39 |

- There is no reference from outside for this scene. Ours and MU are held against TGP's render of 1,024 samples, TGP
  against ours; the two long renders differ by 0.01% in the mean and by a relMSE of 0.00004, which is the floor of
  the row.
- Scene ready: TGP's after 610 to 620 ms, MU's after 130 to 140 ms. Ours after 1.2 to 1.3 s (measured later than
  the table, 2026-12-23: "A new page's first picture, and a scene made ready").
- Ours' peak of memory is of a path for every pixel at 64 bytes; "Memory" has what the pool takes now.
- The same bits on this scene (320×180, 16 samples): a second run, in a worker, cut up differently, stopped and gone
  on. Dropped 0, cut off 0.

### Cornell box: 1280×720, at most 8 bounces

The renderers in turn, five rounds, 256 samples each after 4 warm-up samples, no read-back (`measure.ts speed`).

| | Ours, no roulette | Ours, roulette from bounce 2 | TGP | TGP, independent random numbers | MU |
|---|---|---|---|---|---|
| Time for a sample, median (min to max), ms | 26.5 (26.3 to 26.6) | 14.5 (14.4 to 14.6) | 25.1 (24.6 to 25.4) | 23.7 (23.5 to 24.6) | 36.4 (36.3 to 36.6) |
| Peak GPU memory, MiB | 70 | 70 | 308 | 308 | 127 |
| Scene ready, ms | 2 | 2 | 8 | 7 | 22 |

- Our shader is ready in 12 to 14 ms. TGP's and MU's are not measured apart from their first samples.
- Today, with the pool of paths, ours without roulette takes 17.3 ms a sample on this scene (`measure.ts schedule`,
  2026-12-17, in "The pool of paths").
- Russian roulette: TGP's starts at the second bounce (the chance is not ours: its is Cycles', ours is the square
  root of the largest channel of the path's weight, at most 0.95). "Ours, roulette from bounce 2" starts where
  TGP's does.
- Random numbers: both use a Sobol' sequence by default. "TGP, independent" switches TGP to its PCG numbers.
- Not matched: how often the canvas is drawn while rendering; MU's settings (its defaults).

### Time to the same error: Cornell box, 256×256, at most 32 bounces

relMSE against Mitsuba 3 at 16,384 samples; time for the render alone (`measure.ts error`). One run each, so
differences under about 10% mean nothing.

| Samples | | Ours, no roulette | Ours, roulette | TGP | TGP, independent | MU |
|---|---|---|---|---|---|---|
| 64 | ms | 298 | 168 | 348 | 349 | 371 |
| | relMSE | 0.0038 | 0.0060 | 0.0104 | 0.0139 | 0.0084 |
| 256 | ms | 1,156 | 644 | 1,099 | 1,051 | 1,493 |
| | relMSE | 0.00077 | 0.0013 | 0.0025 | 0.0037 | 0.0019 |
| 1,024 | ms | 4,594 | 2,520 | 4,050 | 3,751 | 5,857 |
| | relMSE | 0.00020 | 0.00034 | 0.00070 | 0.00109 | 0.00054 |
| 1,024 | time × relMSE | 0.92 | 0.85 | 2.8 | 4.1 | 3.2 |

### Scenes with the layered materials

1280×720, 8 bounces, 64 samples, each renderer against its own 1,024 samples, as the held-out scenes are measured
(`measure.ts materials`), measured 2026-12-21. Time × relMSE (time, relMSE):

| | Shiny balls | Glass balls (16 bounces) | Layer balls | Coat balls | Sheen balls | Blend panes | Film balls | Board panels | Brushed balls | Sponza with the materials its file has |
|---|---|---|---|---|---|---|---|---|---|---|
| TGP | 3.6 (1.9 s, 0.0019) | 28.2 (3.4 s, 0.0083) | 3.4 (1.8 s, 0.0020) | 11.5 (2.2 s, 0.0053) | 9,286 (2.1 s, relMSE 4.5); 8.1 (2.1 s, 0.0038) in another run: "Sheen" has why | 3.6 (2.0 s, 0.0018) | 5.4 (1.9 s, 0.0029) | 1.39 (1.2 s, 0.0012) | 24.0 (2.1 s, 0.0114) | 6.3 (6.4 s, 0.00098) |
| **Ours** | 0.50 (0.52 s, 0.00095) | 7.8 (0.97 s, 0.0081) | 0.66 (0.47 s, 0.0014) | 1.65 (0.56 s, 0.0029) | 0.58 (0.50 s, 0.0012) | 1.10 (0.50 s, 0.0022) | 0.51 (0.48 s, 0.0011) | 0.16 (0.26 s, 0.00062) | 4.4 (0.56 s, 0.0079) | 1.28 (1.2 s, 0.0011) |

- Shiny balls (`trial/src/material-scenes.js`): 15 dielectric balls from nearly smooth to rough on a shiny floor.
  Glass balls: ten balls of glass on a white floor. "Materials and lights, feature by feature" has the other
  scenes, and how far the long renders of the two are apart.

### Under a picture of the sky, under lights without a size, and in the open room

1280×720, 8 bounces, 64 samples (`measure.ts lights`). Ours on the sky balls and the lamp balls is of the eye's
paths alone, as `caustics: false` draws them now: the light's kernel and the photons draw these two scenes today
("Caustics" has their error against a long reference). Time × relMSE (time, relMSE):

| | Sky balls | Lamp balls | Open room |
|---|---|---|---|
| TGP | 400 (2.1 s, 0.193) | 476 (2.2 s, 0.219) | 24.2 (2.1 s, 0.0115) |
| **Ours** | 383 (1.4 s, 0.264) | 477 (1.4 s, 0.347) | 3.2 (1.0 s, 0.0031) |

- Sky balls: the error of both is fireflies: the sun seen in the smooth metal and through the glass, found from the
  floor by scattering alone. Without the brightest 0.1% of the pixels the relMSE is 0.017 (ours) and 0.013 (TGP) at
  640×360. Neither renderer clamps or blurs here (TGP's `filterGlossyFactor` and clamps are off for the
  comparison).
- Lamp balls: TGP's renders of this scene are not the same from run to run, so its 64 samples are held against its
  whole long render, as ours are, and its number moves from one measurement to the next (470 and 558 in two
  others; relMSE 0.219 and 0.257). Through nearly smooth glass (roughness 0.05) a light without a size is found by
  a few samples in thousands by the eye's paths, in ours and in TGP alike: at 1,024 samples blocks beside the glass
  ball were 30% to 60% apart between two seeds of ours. That is why the lamp balls' glass is rougher than the sky
  balls'.
- **A renderer without a seed** (TGP): its 64 samples are the first 64 of its 1,024. They are held against the
  other 960 (the long render less its start), which share nothing with them, and scaled by (N + n)(N − n) / N² to
  what 1,024 samples of their own would give (0.4%). Ours always has a long render of another seed.

## Denoising

`measure.ts denoise`, 1280×720 (measured 2026-12-13 and 14: the render times are of then, and the sky balls and the
lamp balls were drawn by the eye's paths alone). Two steps after a render: the guides (`Renderer.guides`, an entry
point of its own in the shader, so a render that is not denoised runs none of it): for each pixel the colour and the
normal of the first surface that is not a mirror or clear glass, found through those, 16 rays a pixel; then
[oidn-webgpu](https://github.com/pissang/oidn-webgpu) 0.7.1 (MIT) on the renderer's own device (default limits, no
optional feature, 32-bit floats) with OIDN's weights `rt_hdr_alb_nrm_small.tza` (Apache 2.0, 641 KB; not in the npm
package: taken from MuTracer's). The error is against the long render (1,024 samples of another seed), whose own
noise is the floor in the last column: an error near it cannot be told from none.

| Scene | Samples | Render ms | Guides ms | Denoise ms | relMSE before | relMSE after | Mean after / before | Floor |
|---|---|---|---|---|---|---|---|---|
| Sponza with its maps | 1 | 50 | 120 | 195 | 0.1022 | 0.00221 | 1.0008 | 0.00005 |
| | 4 | 163 | 114 | 201 | 0.0227 | 0.00093 | 0.9997 | |
| | 16 | 623 | 125 | 204 | 0.0048 | 0.00039 | 0.9996 | |
| | 64 | 2,428 | 117 | 229 | 0.0011 | 0.00022 | 1.0010 | |
| | 256 | 9,601 | 114 | 213 | 0.0003 | 0.00014 | 1.0003 | |
| Open room | 1 | 29 | 23 | 217 | 0.2597 | 0.00079 | 0.9989 | 0.00017 |
| | 4 | 77 | 19 | 205 | 0.0518 | 0.00040 | 0.9976 | |
| | 16 | 277 | 21 | 212 | 0.0124 | 0.00028 | 0.9990 | |
| | 64 | 1,053 | 20 | 209 | 0.0031 | 0.00024 | 1.0002 | |
| | 256 | 4,111 | 19 | 210 | 0.0009 | 0.00021 | 0.9996 | |
| Glass balls | 1 | 50 | 41 | 208 | 0.6160 | 0.00276 | 0.9919 | 0.00045 |
| | 4 | 148 | 39 | 220 | 0.1424 | 0.00143 | 0.9961 | |
| | 16 | 510 | 40 | 210 | 0.0322 | 0.00090 | 0.9967 | |
| | 64 | 1,922 | 38 | 205 | 0.0080 | 0.00074 | 0.9990 | |
| | 256 | 7,497 | 45 | 212 | 0.0023 | 0.00060 | 0.9999 | |
| Sky balls | 1 | 45 | 44 | 205 | 10.08 | 0.00622 | 0.9874 | 0.00835 |
| | 16 | 380 | 38 | 206 | 0.7277 | 0.00428 | 0.9926 | |
| | 256 | 5,843 | 39 | 217 | 0.0572 | 0.00458 | 0.9966 | |
| Lamp balls | 1 | 33 | 41 | 199 | 5.959 | 0.00892 | 0.9684 | 0.02084 |
| | 16 | 364 | 30 | 221 | 1.1725 | 0.00495 | 0.9846 | |
| | 256 | 5,613 | 33 | 202 | 0.1447 | 0.00483 | 0.9929 | |

- **Time to a quality.** Sponza: 4 samples denoised (0.48 s in all) are where 64 samples are without (2.4 s), and
  16 denoised (0.95 s) where 256 are (9.6 s). Open room: 1 sample denoised (0.27 s) is where 256 are (4.1 s).
- **Brightness.** Kept within 0.4% where the render has no fireflies (Sponza, the open room, the glass balls from 4
  samples). Where it has (the sky and lamp balls as the eye's paths alone draw them: light that reaches the floor
  through glass and off mirrors, as rare bright samples) the denoiser takes them for noise: 0.7% darker at 16
  samples on the sky balls, 1.5% on the lamp balls, 3.2% at 1 sample. The denoised image is not one that loses no
  light; the render under it still is.
- **Caustics** that the samples did not find become a faint smooth patch, and the sparkle around them goes
  (`out/show/denoise/lamp_balls_*`): the denoiser cannot give back what the samples did not find. "Caustics" has
  the denoiser on what the light's kernel draws.
- **Fine detail** (Sponza's textures; the brightness less its 5×5 mean, the part that goes with the long render's
  over the long render's own): 0.61 denoised at 16 samples, 0.66 at 64, 0.73 at 256, where the render itself has
  0.80, 0.85 and 0.86. The albedo guide keeps the textures' edges; the finest grain is smoothed, at every count.
- **The same bits**: the guides and the denoised image, made twice, in every row.
- MuTracer's own denoised output was not measured (its denoiser is not wired into the harness).

**In the product** the shell's `render` and the editor's final picture are denoised with this network
(`sandbox/denoiser.ts`), after `renderShot` has taken the samples. As it runs there (1280×720, guides of 16 rays,
2026-12-23; the samples' time, then the relMSE as gathered → denoised; the guides and the denoiser add 0.2 to 0.35 s).
The error is against the mean of two renders of 2,048 samples of other seeds, with the light's kernel (the eye's
paths alone leave the long render of the sky balls too noisy to measure against: the table above); the floor is one
of the two against that mean:

| Scene | 64 samples | 256 samples | Floor |
|---|---|---|---|
| Sponza with its maps | 1.7 s: 0.00077 → 0.00014 | 8.1 s: 0.00017 → 0.00008 | 0.00001 |
| Open room | 0.49 s: 0.0016 → 0.00010 | 2.2 s: 0.00036 → 0.00007 | 0.00004 |
| Glass balls | 1.1 s: 0.0065 → 0.00031 | 5.6 s: 0.0017 → 0.00021 | 0.00010 |
| Sky balls | 2.3 s: 0.0078 → 0.00033 | 9.7 s: 0.0025 → 0.00023 | 0.00009 |
| Lamp balls | 2.0 s: 0.092 → 0.0014 | 8.4 s: 0.076 → 0.0012 | 0.0009 |
| Dark rooms (held out) | 0.85 s: 0.0152 → 0.00030 | 3.9 s: 0.0026 → 0.00029 | 0.00027 |
| Board panels | 0.32 s: 0.00035 → 0.00011 | 1.2 s: 0.00007 → 0.00005 | 0.000004 |
| Water over the floor (`caustic_water`) | 2.0 s: 0.0013 → 0.00008 | 9.0 s: 0.00035 → 0.00005 | 0.00002 |
| Blend panes | 0.65 s: 0.0019 → 0.00008 | | 0.00003 |

- In all but the board panels, 64 samples denoised have less error than 256 as gathered, in a quarter of the time.
  Four times the samples take 1.0 to 2.1 times off the denoised error: what is left after the denoiser falls slowly
  with the samples' noise.
- The network does not blur what is clean: given the long render it returns it within the floor in every scene.
  What the denoised picture loses at 64 samples is set by the samples' noise (Sponza's finest weave and stone in
  the dark: fine detail 0.78, 0.85 at 256 samples) and by noise in the guides.
- **The guides decide nothing by chance.** Where a guide's ray chose by chance (reflected or let through at glass,
  there or not at a surface that is partly there), 16 rays left noise in the guides, and the denoiser kept it as
  grains: with such guides the 64-sample error is 0.00039 on the glass balls, 0.00044 on the sky balls, 0.00012 on
  the water and 0.0011 on the blend panes (0.00019 with 256 such rays, 0.00010 with 1,024). Behind a lens 16 rays
  are enough (glass balls, lens radius 0.06: 0.00027, with 256 rays 0.00026).
- The lamp balls and the dark room are at their floor: the long renders there still have fireflies (rough glass
  under lights without a size; light through a doorway), and the denoised picture has none.
- Measured and not kept: cutting single bright pixels before the denoiser (no gain with clean guides, 11% more
  error on the lamp balls); the image divided by the albedo, denoised with a white albedo and multiplied back
  (Sponza −11%, board panels −35%, open room +8%, water +19%); a set input scale in place of the denoiser's own
  exposure (between −11% and +13%).

Pictures (noisy, denoised, the long render; and the guides): `out/show/denoise/`.

## The cache of light

Beside the kernels: **a cache of light** (`RenderOptions.cache`; a hash grid as in SHaRC). It is the one thing
here that blurs light the kernels find without bias, and it does not pay in every scene, so the render itself
finds out whether it does (below) unless `cache` says otherwise. `cache: false` is the exact renderer, which is
what this file measures wherever it does not name the cache.

- What it does: the scene's surfaces are cut into cells (a grid whose side grows with the distance to the
  camera; one cell for each side a surface faces and each count of bounces a path meets it after). A path may
  end at a rough surface after the first, where it has scattered widely and its ray is longer than two cells.
  One sample in four is followed as without the cache and leaves, in the cell of the first such surface, what
  light left the surface there. The other three end there with the cell's mean light, where the cell holds 32
  samples or more. The cells learn only from samples that end in no cell, so a cell's error is not passed on to
  other cells.
- A cell is of one count of bounces because its light was followed to the limit of bounces from there: a path
  that ends in it then has the light of a path of its own length, and the image is the exact one's but for the
  blur within a cell. Cells that also learned at the first surface and were read after any count of bounces
  held light the limit cuts. In the open room at 8 bounces (the limit itself cuts 3.7% of the light there, up to
  15% in a block of 16 × 16 pixels at the room's corners) the mean was 0.46% high and blocks at the corners up
  to 6.6%; at 16 bounces every block was within 0.8%. That form gave more where paths are long (time × relMSE
  in the dark rooms −71%, with the small lamp −75%; now −57% and −51%) and is not kept: its image differed
  wherever the limit of bounces shows.
- No cells on metal, glass, a lamp, a surface smoother than roughness 0.3 or one with a clear coat: the light
  that leaves those is not the same in every direction, and a cell holds one mean. With cells on coated surfaces
  the coat balls were up to 12% off in the blocks between the balls; now they are within noise (below).
- The same bits run to run and however the work is cut up (`measure.ts determinism`, its lines "with the cache of
  light": a worker, slices, a time budget, a small pool of paths, 5, 7 or 16 samples at a time, a small pool with
  5 or 7 at a time, stopped part-way, read back and gone on in a new device: all the same image). For that the
  cells take in what the samples left when every pixel has 4, 8 and 16 samples and then every 16: a sample reads
  only what the stretches of samples before its own left.
- **The render chooses** (without `cache`, or `cache: 'auto'`). It starts with the cache. Over each pixel's
  samples 8 to 15 the kernels sum, apart for the samples that end in no cell and for the others, how far a
  sample is from the pixel's mean so far (as relMSE counts it) and how many segments its path took. When every
  pixel has 16 samples the cache stays if (spread with it over spread without) × (segments with it over segments
  without) × 1.1 is under 1, and else the render goes on with the kernels that have none of its code. The sums
  are whole numbers of the samples themselves, so the choice, and the image, are the same run to run and however
  the work is cut up (`measure.ts determinism`: a scene where it stays and one where it goes, each run twice,
  with a small pool of paths, 5 and 7 samples at a time, stopped before the choice and after it, read back and
  gone on in a new device). 1.1 is the cache's own work where it ends no path (measured: 1.01 to 1.12 of the
  time on an M2 Max; `COST` in `gpu/cache.ts`).
- Against a render of 4,096 samples without it (1,280×720, `measure.ts cache`, a new page for each render; ms
  and relMSE at 256 samples; the other columns are time × relMSE against the render without the cache; the rows
  of a scene are of one run). The five rows with the light's kernel (the small lamp, the sky balls, the lamp
  balls, the water, the sun) are of before its paths were aimed group by group: both their times are 16% to 36%
  lower now ("Time for a sample"):

| Scene | ms, without → with | relMSE, without → with | The cache always | The render chooses: | 16 samples | 64 samples | 256 samples |
|---|---|---|---|---|---|---|---|
| Open room | 2,157 → 1,666 | 0.00075 → 0.0004 | −59% | stays | −30% | −54% | −59% |
| Dark rooms (held out) | 3,454 → 3,042 | 0.006 → 0.003 | −57% | stays | −12% | −41% | −56% |
| Caustics: a small lamp | 11,539 → 11,565 | 0.0018 → 0.00086 | −51% | stays | +3% | −65% | −51% |
| Sponza, plain surfaces | 6,920 → 6,838 | 0.0012 → 0.00066 | −44% | stays | +5% | −17% | −45% |
| Textured panels | 1,071 → 1,151 | 0.00013 → 0.00009 | −30% | stays | −7% | −25% | −30% |
| Sponza with its maps | 5,001 → 5,055 | 0.00024 → 0.0002 | −14% | goes | +4% | +2% | +2% |
| Field of instances (held out) | 2,055 → 2,177 | 0.00037 → 0.00032 | −7% | goes | +12% | +9% | 0% |
| Panes that are partly there | 2,049 → 2,041 | 0.00054 → 0.0005 | −7% | goes | +7% | +3% | 0% |
| Sky balls | 13,881 → 14,082 | 0.0024 → 0.0023 | −4% | goes | +2% | 0% | +3% |
| Shiny balls | 2,138 → 2,194 | 0.00022 → 0.00021 | −3% | goes | +7% | +2% | +1% |
| Lamp balls | 11,296 → 11,575 | 0.0776 → 0.0771 | +2% | goes | +5% | +1% | 0% |
| Caustics: water over the floor | 13,028 → 13,693 | 0.00036 → 0.00036 | +3% | goes | +5% | +1% | 0% |
| Caustics: the sun | 12,583 → 13,108 | 0.00009 → 0.00009 | +4% | goes | +3% | +1% | +2% |
| Glass balls | 3,893 → 4,332 | 0.002 → 0.0019 | +9% | goes | +19% | +8% | +1% |
| Coat balls | 2,380 → 2,667 | 0.00079 → 0.00079 | +12% | goes | +21% | +9% | +1% |

- The converged image: a render of 4,096 samples with the cache all the way against one without, beside what
  two renders without it differ by, which is noise alone. The image's mean, and the means of blocks of 16 × 16
  pixels: the rms over the blocks and the block that is off most (a block darker than a twentieth of the image's
  mean is held against that):

| Scene | Mean of the image | Blocks, rms (noise alone) | The block off most (noise alone) |
|---|---|---|---|
| Open room | 0.00% | 0.05% (0.06%) | 0.3% (0.4%) |
| Dark rooms (held out) | −0.29% | 1.55% (1.81%) | 9.8% (10.6%) |
| Caustics: a small lamp | +0.01% | 0.62% (0.22%) | 35.2% (6.7%) |
| Sponza, plain surfaces | −0.04% | 2.55% (2.30%) | 109.2% (93.6%) |
| Textured panels | 0.00% | 0.22% (0.03%) | 1.5% (0.3%) |
| Sponza with its maps | 0.00% | 0.91% (0.86%) | 5.1% (4.7%) |
| Field of instances (held out) | 0.00% | 0.04% (0.04%) | 0.3% (0.3%) |
| Panes that are partly there | 0.00% | 0.19% (0.04%) | 1.7% (0.4%) |
| Sky balls | −0.02% | 0.25% (0.10%) | 2.8% (1.8%) |
| Shiny balls | −0.02% | 0.22% (0.05%) | 3.8% (0.5%) |
| Lamp balls | −0.02% | 0.62% (0.60%) | 12.8% (14.7%) |
| Caustics: water over the floor | +0.01% | 0.13% (0.09%) | 0.8% (1.7%) |
| Caustics: the sun | −0.01% | 0.81% (1.58%) | 32.9% (83.4%) |
| Glass balls | 0.00% | 0.09% (0.09%) | 0.9% (0.7%) |
| Coat balls | 0.00% | 0.07% (0.07%) | 0.7% (0.7%) |

- So: where light comes by many bounces between rough surfaces (the rooms, Sponza's plain surfaces, the panels)
  and where a small lamp's light goes about a room, the same quality takes 0.41 to 0.7 of the time, and the
  render keeps the cache in all five. Sponza's number at 256 samples moves with a few very bright pixels (its
  block that is off most is as far off without the cache); at 64 samples it is −17%.
- Where the render lets the cache go it has paid for it over 16 samples: 0% to 3% of a render of 256 samples, 0%
  to 9% of one of 64. The kernels without the cache are compiled from the render's start, so the switch does not
  wait for them. It lets go five scenes where the cache all the way gains a little (Sponza with its maps −14%,
  the field and the panes −7%, the sky balls −4%, the shiny balls −3%), and every scene where it loses.
- The image where the cache stays: in the open room, the dark rooms and Sponza the blocks are as far off as
  noise alone; the dark rooms' mean is 0.29% low; in the textured panels a block is up to 1.5% off (the cell's
  mean stands for the texture's colours within it). With the cache all the way where the render lets it go, a
  block is up to 3.8% off (the shiny balls, in blocks with a twentieth of the image's light). The small lamp's
  35% is one pixel with one very bright sample (11.6 against 0.18 around it). Where the render lets the cache go
  the first 16 samples are the cache's and the rest exact (at 256 samples the mean of the render without it, to
  0.01%).
- A form in which every sample ended in a cell and every sample fed the cells gave much more in the dark rooms
  (time × relMSE −91%) and a mean 3.5% high in the open room at 8 bounces, growing with the samples. Not kept;
  how much of the 3.5% was light the limit of bounces cuts (3.7% there) and how much the cells' own error passed
  on was not measured. Nor a form in which the cells took in every 8 passes (a little faster, and the image
  changed with how the work was cut up and with the samples reached at a time).
- What it costs and what is missing: one small kernel more to compile, and with 'auto' the kernels without the
  cache beside them (a new page's first picture comes 5 to 17 ms later); 48 MB of cells and 48 bytes a path of
  the pool (the peak of GPU memory is 72 MiB higher while the cache stays, 44 to 58 MiB where it went); a fixed
  number of cells (2^20: two places that fall on one cell are found out and the cell is not used); light that
  the caustics' kernel brings is not in the cells; a camera that moves starts the cells again. Renders without
  it: the same bits, and the bench's times within its spread (±2% from one session to another).

## Caustics

What draws them (`RenderOptions.caustics`; `false` leaves everything to the paths from the eye):

- **The light's kernel.** Light that leaves a lamp, meets a link first (a metal or clear glass with a roughness
  under 0.25, dispersive glass among them) and then reaches the eye is found from the lamp's side too: paths leave
  the lamps towards up to 8 balls around groups of links and are joined to the eye at every rough surface after the
  first link, and at a scattering in fog. 1/2 path leaves the lamps for every pixel and sample. The two kernels
  share a path by the power heuristic of their densities, so nothing is counted twice or lost.
- **Where a path is aimed**: the places in the cone or disc towards a ball are the cells of a grid, one path of a
  round to a cell, and the 64 paths of a group of threads take 8 × 8 neighbouring cells and one ball, so that they
  walk the same boxes and triangles ("Where the time goes"). A path's place in its cell moves round by round along
  a sequence that fills the cell evenly; the lamp, the point on it and everything after the first link come from
  the sequence all the paths of all rounds share.
- **Which link a path is aimed at**: among the balls around the links, by the solid angle each fills from the lamp
  times its share. The shares come from what the picture got through each ball in the samples so far (both kernels
  count it, one path in 8; set after samples 1, 2, 4, 8, 16 and 32; a quarter stays dealt by solid angle alone).
  Without them a large mirror beside a small glass ball took nearly all the paths: the grain of the ball's caustic
  at 256 samples was 0.278, with them 0.0330 (0.0354 with no mirror in the scene); the picture's mean is the same.
  A scene whose links are in one ball keeps its bits. The shares are used only where the counts promise half the
  noise or less (`AIM_WORTH`): aimed anew the paths meet more links and a sample takes up to 24% more time. At equal
  time (three rounds, error against 8192 samples): the ball beside the mirror 0.04 times the error; `caustic_small`,
  where the counts promise 1.3 times less noise, 1.11 to 1.15 times the error with the shares always used, so there
  they are not; `caustic_sun` 1.01.
- **The lamps it covers**: lights without a size (point, spot, the sun), emitting surfaces that fill no more than
  0.25 sr from the middle of the links, and the sky's picture where it has a texel 100× its mean. Larger lamps and
  an even sky are left to the paths from the eye.
- **The render chooses whether the kernel stays** (unless `RenderOptions.caustics` says; `true` keeps it) where the
  paths from the eye find every lamp it covers often: the emitting surfaces of each material fill 0.01 sr or more
  from the middle of the links, and a sun has a disc that large. When every pixel has 8 samples, the paths from the
  eye alone take the samples of the same numbers once more, into an image the render does not keep, and the spread
  of a sample of each kind is held against the other's ("Where the render chooses whether the light's kernel
  stays"). Where the kernel does not pay, the render goes on by the paths from the eye alone: what the kernel summed
  in the 8 samples goes into the image, its buffers are freed, and in fog no lamp counts as a beam. Under a smaller
  lamp, a light without a size, the sun's disc or a sky's bright texel the kernel always stays.
- **Photons gathered**, for the paths no other part finds (from the camera through links to a rough surface, and
  from there through links to a lamp the light's kernel covers: caustics seen through glass or water, or in a
  mirror). The light's kernel leaves photons at rough surfaces after links; an eye path that came through links
  gathers them at the first rough surface it saw through links and at every one after it, and gives up its own way
  to those lamps through links from there. One radius for the image, 3 pixels wide at the links at first, shrinking
  by Knaus and Zwicker's sequence (α = 2/3) stretch by stretch (a sample at the default), so the limit is the exact
  image; within the radius light is blurred (README, "What an image may change"). A grid of 1.77 million slots
  (65,536 blocks of 3 × 3 × 3 cubes, a slot for each cube) keeps one photon a slot, chosen evenly by a seeded key,
  with the count of those that fell there: no light is lost. Where the eye's path and the photon each carry one
  wavelength, the path gathers the photons within a span of its own: 8 rows of the table of 255 either way in the
  first stretch, shrinking with the radius.
- **The sun has a size.** A directional light's disc is 0.53° across (`extractScene`'s `sunAngle`; 0 for none). The
  eye's paths find the disc by direction, weighed against looking for it, and the light's kernel sends its paths
  from directions in the disc, so a caustic of the sun has soft edges and the eye's glints of it are finite.
- **The smoothest surface has no facets far from its plane.** A roughness under 0.032 is drawn with the least
  alpha, 10⁻³, and at that alpha no facet leans further from the surface than 10 alphas (0.57°): the surface's own
  facets, a thin wall's and a clear coat's. GGX has 1 in 101 of its facets beyond, as far as 90°; they are left out
  and the rest carry their share, so a surface gives back what it did (`glass_balls`' mean moves by 0.001%). A path
  that took one of them at a smooth surface and then reached a small lamp or the sun's disc by further smooth
  surfaces was a single bright pixel, since no other path finds that light. At 256 samples, two seeds, relMSE on
  the whole image, before → after: `caustic_prism_sun` 0.531 and 0.0016 → 0.00022 and 0.00022 (no pixel is over the
  reference by 1), `caustic_prism_small` 0.024 and 0.015 → 0.013 and 0.0060, `caustic_prism_tiny` 0.112 and 0.027
  → 0.012 and 0.020, `caustic_prism_sky` 0.0030 → 0.0022; the other twelve scenes with caustics are within 3% of
  what they were. The time of a sample is the same (four scenes, three rounds each way: −0.5%, within the noise).
- **A pane** (thin smooth glass with nothing else on it) lets shadow rays and the kernel's joins through; paths
  cross it without a bounce.
- **A one-sided face** seen from behind: a ray that passed it keeps its path with the eye, and ends a light path or
  its join.

### Every scene against a long reference

`measure.ts caustics2 --counts=16,64,256`, 1280×720, at most 12 bounces, measured 2026-12-22. References as the
README's "Long references" says: the eye's paths alone where they converge (for the sun, with a disc 0.1 rad wide:
`…_wide`); for a light without a size a stand-in of the same power the eye converges on, named here; for the sun's
own disc and for fog under a light without a size, the full renderer at many samples, which shows noise and not a
wrong mean. "Floor" is the reference's own error from noise over the region. Region relMSE; means are whole image /
region at 256 samples; time for a sample at 64. `caustic_large` and `caustic_fog_large` are the two scenes of the
table where the render chooses whether the light's kernel stays: it stays in the first and goes in the second,
whose time is of 8 samples with the kernel and 56 without. `caustic_large`'s errors are of a run with one bright
dot in the region: 0.0017 at 16 samples where five other seeds give 3.9·10⁻⁴ to 6.3·10⁻⁴ (3.9·10⁻⁴ to 4.8·10⁻⁴ over
six seeds before the paths were aimed group by group).

The scenes (`trial/src/material-scenes.js`): a clear glass ball and a polished metal ring on a grey floor before a
grey wall in a dark room, under a 10 cm lamp (`small`), a 1.5 m lamp of the same power (`large`), a 6 m one
(`huge`, left to the eye), a point light (`point`; `tiny` is a 2 cm ball that sends what the point does) or the
sky's picture (`sky`). `mirror`: a mirror on the wall, in which the floor shows. `glossy`: the floor a shiny
dielectric. `water`: the ball and ring gone, a rippled water surface over the floor, which is seen only through it
(`gloss`, `coat`, `metal`: that floor polished, under a clear coat, a rough metal). `prism`: a three-sided prism and
a cut ball of glass that bends colours apart. `close`: seen close. `fog`: in fog (0.1 a metre). `caustic_sun`: cut
glass in the sun (a faceted ball and a twelve-sided glass on a table). `caustic_sun_mirror`: the sun in an upright
mirror at 45°. `caustic_window`: a room lit by the sun through a window of thin glass, seen from outside through
the pane, and from `inside`.

| Scene | Reference (samples) | Floor | 16 samples | 64 | 256 | Means at 256 | ms a sample |
|---|---|---|---|---|---|---|---|
| `caustic_small` | eye, 16384 | 0.0031 | 0.0034 | 0.0031 | 0.0031 | 1.0001 / 1.0005 | 26.3 |
| `caustic_point` | stand-in caustic_tiny, eye, 65536 | 0.0054 | 0.0067 | 0.0062 | 0.0061 | 1.0062 / 1.0075 | 26.3 |
| `caustic_glossy_small` | eye, 16384 | 0.0029 | 0.0033 | 0.0030 | 0.0029 | 1.0001 / 1.0007 | 26.4 |
| `caustic_large` | eye, 16384 | 1.2·10⁻⁵ | 0.0017 | 1.9·10⁻⁴ | 4.0·10⁻⁵ | 1.0000 / 1.0006 | 31.5 |
| `caustic_huge` | eye, 16384 | 1.2·10⁻⁶ | 0.0020 | 3.8·10⁻⁴ | 8.4·10⁻⁵ | 1.0000 / 1.0000 | 10.6 |
| `caustic_mirror` | eye, 16384 | 0.0077 | 0.0092 | 0.0079 | 0.0076 | 1.0006 / 1.0022 | 18.5 |
| `caustic_close` | eye, 16384 | 0.017 | 0.041 | 0.037 | 0.022 | 1.0075 / 1.0075 | 36.4 |
| `caustic_water` | eye, 16384 | 0.072 | 0.082 | 0.080 | 0.079 | 1.0002 / 1.0008 | 35.5 |
| `caustic_water_close` | eye, 16384 | 0.098 | 0.139 | 0.120 | 0.113 | 0.9979 / 0.9979 | 43.8 |
| `caustic_water_point` | stand-in caustic_water_tiny, eye, 65536 | 0.117 | 0.166 | 0.162 | 0.161 | 1.0064 / 1.0063 | 36.6 |
| `caustic_water_gloss` | eye, 16384 | 0.071 | 0.081 | 0.079 | 0.078 | 1.0003 / 1.0009 | 35.9 |
| `caustic_water_coat` | eye, 16384 | 0.072 | 0.099 | 0.084 | 0.080 | 1.0004 / 1.0006 | 38.0 |
| `caustic_water_metal` | eye, 16384 | 0.030 | 0.045 | 0.035 | 0.033 | 1.0000 / 0.9998 | 34.4 |
| `caustic_water_sun` | full, 16384 | 1.4·10⁻⁵ | 0.0047 | 0.0012 | 3.3·10⁻⁴ | 1.0000 / 1.0001 | 39.3 |
| `caustic_water_sun_wide` | eye, 32768 | 0.0043 | 0.0095 | 0.0057 | 0.0047 | 0.9992 / 0.9979 | 39.8 |
| `caustic_sun` | full, 16384 | 5.1·10⁻⁶ | 0.0032 | 7.4·10⁻⁴ | 1.9·10⁻⁴ | 0.9999 / 1.0000 | 30.4 |
| `caustic_sun_wide` | eye, 32768 | 0.0019 | 0.067 | 0.0082 | 0.0040 | 0.9981 / 0.9982 | 31.7 |
| `caustic_sun_mirror` | full, 16384 | 4.7·10⁻⁸ | 5.5·10⁻⁵ | 1.3·10⁻⁵ | 3.0·10⁻⁶ | 1.0000 / 1.0000 | 6.6 |
| `caustic_sun_mirror_wide` | eye, 65536 | 1.2·10⁻⁴ | 1.8·10⁻⁴ | 1.3·10⁻⁴ | 1.2·10⁻⁴ | 1.0000 / 1.0000 | 6.4 |
| `caustic_window` | eye, 16384 | 0.0016 | 0.088 | 0.023 | 0.0069 | 1.0000 / 0.9995 | 15.6 |
| `caustic_window_inside` | eye, 16384 | 0.0011 | 0.0075 | 0.0027 | 0.0015 | 0.9998 / 0.9996 | 28.9 |
| `caustic_sky` | eye, 32768 | 8.8·10⁻⁴ | 0.170 | 0.030 | 0.0069 | 1.0001 / 1.0003 | 32.3 |
| `caustic_prism_small` | eye, 32768 | 0.0075 | 0.131 | 0.713 | 0.092 | 1.0003 / 1.0017 | 30.7 |
| `caustic_prism_sky` | eye, 32768 | 0.0037 | 0.089 | 0.032 | 0.013 | 1.0004 / 1.0028 | 33.3 |
| `caustic_prism_sun` | full, 16384 | 2.1·10⁻⁵ | 0.0032 | 8.1·10⁻⁴ | 2.3·10⁻⁴ | 0.9999 / 0.9999 | 28.9 |
| `caustic_prism_sun_wide` | eye, 32768 | 1.8·10⁻⁴ | 0.0037 | 0.0022 | 6.3·10⁻⁴ | 1.0000 / 1.0000 | 29.7 |
| `sky_balls` | eye, 16384 | 0.0028 | 0.050 | 0.020 | 0.0076 | 1.0000 / 1.0000 | 34.9 |
| `lamp_balls` | eye, 16384 | 8.5·10⁻⁴ | 0.593 | 0.102 | 0.076 | 1.0000 / 1.0000 | 31.1 |
| `glass_balls` | eye, 16384 | 7.4·10⁻⁵ | 0.081 | 0.020 | 0.0047 | 1.0000 / 1.0000 | 15.0 |
| `caustic_fog_large` | eye, 16384 | 2.7·10⁻⁵ | 0.026 | 0.0067 | 0.0017 | 1.0001 / 1.0001 | 22.3 |
| `caustic_fog_small` | eye, 16384 | 8.6·10⁻⁴ | 0.277 | 0.064 | 0.019 | 1.0002 / 1.0002 | 38.3 |
| `caustic_fog_point` | full, 4096 | 5.3·10⁻⁴ | 0.132 | 0.035 | 0.0093 | 0.9996 / 0.9996 | 39.9 |
| `caustic_fog_sun` | full, 4096 | 6.3·10⁻⁵ | 0.0057 | 0.0015 | 5.8·10⁻⁴ | 0.9999 / 0.9999 | 43.8 |
| `caustic_fog_sun_wide` | eye, 16384 | 1.3·10⁻⁴ | 0.0082 | 0.0022 | 6.7·10⁻⁴ | 1.0001 / 1.0001 | 44.9 |

- Against a stand-in the means carry the stand-in's own offset (`caustic_point` +0.6% to +0.75%): a point light
  against a 2 cm ball that sends the same light is 0.7% apart, the ball's triangles being that much less than a
  ball.
- The parts add up to the eye-only truth (the means of the table). The focused spot seen close (`caustic_close`)
  reads 1.0075: with 32,768 and 49,152 samples for the truth the focused spot and the prism are within 0.7% over
  ±10 pixels and 1.0005 over the region.
- The sun in an upright mirror at 45°: the patch on the floor is 2.0003 times the floor beside it (2 is right;
  `measure.ts caustics`).
- **The same bits** run to run, in a worker, with a small pool of paths, resumed inside a stretch, in steps, and
  with the cache of light (`measure.ts determinism`: its lines of `caustic_water`, of `caustic_fog_small` and of
  `caustic_prism_sky`). The light's kernel's sums are whole numbers (1/1024 of a unit, rounded up or down by
  chance), 64 bits a colour, added atomically. Where the render chooses whether the kernel stays (`caustic_large`,
  where it stays, and `caustic_fog_large`, where it goes): the same bits in a worker, with a small pool, in steps
  of 3, 4 and 5 samples, stopped before the choice's first reading, between it and the choice, and after the
  choice, and with the cache of light chosen too; where it stays, the image is that of `caustics: true`.
- **What it costs.** Nothing where it has nothing to do: without a link, or with only large lamps or an even sky,
  the scene's shader is the one it had, and scenes without caustics keep their bits and times. Where it works: the
  ball-and-ring scene takes 10.6 ms a sample under the 6 m lamp, which is left to the eye, and 26.3 to 31.5 ms
  under the lamps the kernel covers (the table); in fog 13.7 against 38 to 45 ms a sample and 170 against 260 MiB.
  Under the 1.5 m lamp in fog that is more time to the same error over the whole image, whose noise is the fog's
  own, and the render goes on without the kernel there. Memory: the kernel's sums (32 bytes a pixel) and its
  photons (18 bytes a pixel), and the grid ("Memory").
- **The eye's paths alone in fog**, region relMSE at 16 / 64 / 256 samples (the table has the kernel's): the sun
  0.1 rad wide 0.140 / 0.034 / 0.0089; a 10 cm lamp 0.873 / 0.268 / 0.072; a 1.5 m lamp 0.028 / 0.0069 / 0.0017.
- **In fog a small lamp counts as a beam** for a path that the fog has scattered and whose kernel has all of what it
  finds (its first surface was glass or a mirror, or it passed a face with one side before the fog scattered it or
  on its way out of the fog): where such a path leaves a link, straight from the fog or after rough surfaces, a lamp
  or a sun's disc smaller than half of all directions over the samples the pixel has had counts as that wide and as
  much dimmer (README, "What an image may change"). Such a path found the lamp seldom, and then as one very bright
  pixel: the 0.074 below is camera, glass, fog, floor, glass, sun. 256 samples, relMSE on the whole image, seeds 1 and 2: `caustic_fog_sun` 0.074 and 0.00073 → 0.00050 and
  0.00045, with no pixel over the reference by 1 (3 and 2 before); the sun 0.1 rad wide 0.0012 → 0.00067;
  `caustic_fog_small` 0.0198 → 0.0192; the 1.5 m lamp's and the point light's errors as before (the point light's
  image the same bits). The means moved by 0.02% at most. The scenes without fog have the same bits (nine checked).
  A sample's time, three rounds in turn: `caustic_fog_sun` +2.7%, `caustic_fog_small` +0.2%, four scenes without fog
  +0.1% to +0.7%.

### Where the render chooses whether the light's kernel stays

`measure.ts chosen`, 1280×720, at most 12 bounces, measured 2026-12-22. The scenes of the table above under a 40 cm
lamp (`medium`, 0.0125 sr from the middle of the links) and under the 1.5 m lamp (`large`, 0.175 sr), and five
scenes of `held-out.js`, which are reported here and chose nothing: the metal balls (8 bounces, 0.239 sr), the lit
room (0.061 sr), the desk, the corridor and the bath.

- **Spread**: the first 8 samples in two halves of 4, with the kernel and by the paths from the eye alone (the same
  sample numbers, so the same paths from the eye). In up to 131,072 pixels, whole rows spread evenly over the image,
  the square of what the two halves' luminance differ by, divided as relMSE divides by the image with the kernel,
  is summed for each kind; the number is the kernel's sum over the other's. The image a pixel is divided by is the
  mean of the 4 pixels on each side of it in its row, not the pixel's own. The kernel stays below 0.4: a sample
  with it takes about 3 times as long (1.9 to 3.8 times in the table; 2.8 to 5.4 times before its paths were aimed
  group by group, and the kernel stayed below 0.3), and the halves overstate its spread about 1.2 times.
- **The error in the same time**: relMSE over the whole image from two seeds of each kind (half the mean square
  they are apart by, against the mean of the four renders), at 64 samples with the kernel and, from 256 samples,
  at the samples the paths from the eye alone take in the time of those 64.

| Scene | Spread | The kernel | ms a sample with it / without | relMSE at 64 samples with it | Without it, in the same time |
|---|---|---|---|---|---|
| `caustic_medium` | 0.112 | stays | 27.0 / 10.1 | 1.9·10⁻⁴ | 0.0043 |
| `caustic_water_medium` | 0.0017 | stays | 36.1 / 12.7 | 0.0014 | 0.203 |
| `caustic_fog_medium` | 0.575 | goes | 38.8 / 13.6 | 0.0102 | 0.0087 |
| `caustic_large` | 0.233 | stays | 28.9 / 10.0 | 1.5·10⁻⁴ | 3.7·10⁻⁴ |
| `caustic_fog_large` | 0.851 | goes | 40.5 / 13.7 | 0.0056 | 0.0023 |
| `caustic_water_large` | 0.030 | stays | 37.0 / 12.7 | 0.0015 | 0.0130 |
| `caustic_mirror_large` | 0.137 | stays | 19.9 / 10.2 | 6.9·10⁻⁴ | 0.0024 |
| `caustic_prism_large` | 0.345 | stays | 34.1 / 8.9 | 0.0012 | 0.0015 |
| `caustic_glossy_large` | 0.247 | stays | 28.9 / 10.3 | 1.9·10⁻⁴ | 4.2·10⁻⁴ |
| Metal balls | 0.707 | goes | 31.1 / 11.0 | 0.0075 | 0.0036 |
| Lit room | 0.516 | goes | 46.1 / 19.5 | 0.0181 | 0.0220 |
| Desk (held out) | 0.129 | stays | 26.6 / 8.0 | 5.4·10⁻⁴ | 0.0028 |
| Corridor (held out) | 0.475 | goes | 49.4 / 18.2 | 0.0258 | 0.0277 |
| Bath (held out) | 0.298 | stays | 87.3 / 33.9 | 0.0248 | 0.0412 |

- **Twelve of the fourteen choices are the ones the errors call for**, two of the three held-out scenes among
  them: on the desk the kernel leaves 5.1 times less error in the same time and stays, in the bath 1.7 times less
  and stays. In the corridor (held out) and the lit room it goes where it would leave 1.08 and 1.22 times less
  (1.04 to 1.31 and 1.14 to 1.27 over the three runs): there a sample with the kernel takes 2.4 and 2.7 times as
  long, not 3. With the times measured, the spread puts the kernel 0.55 to 1.7 times as far ahead as the errors
  do (0.18 times in `caustic_medium`, far on the kernel's side either way); on the three held-out scenes 0.55,
  0.86 and 0.94 times, in the lit room 0.81 (6.2 times by the rule of 2026-12-21).
- **The times and the last column are the median of three runs** (the times move by up to a fifth from run to
  run when other work shares the machine; the spread and the error with the kernel do not move). The errors are
  of one pair of seeds each; how far another pair would move them is not measured.
- **The kernel's cost was 4 until its paths were aimed group by group**, and the kernel stayed below 0.3. All
  fourteen choices were then the ones the errors called for at the times of then (the same spreads; the kernel
  went behind the prism, where it left 0.90 of the error then and leaves 1.23 times less now, and in the corridor
  and the lit room the two kinds were 0.87 and 0.88 apart). The cost is the median of the eleven scenes that are
  not held out, 2.8, rounded.
- **Close calls stay close calls.** The bath's 0.298, `caustic_prism_large` 0.345, the corridor's 0.475 and the lit
  room's 0.516 lie around 0.4, and in those four scenes the two kinds are within 1.7 times of each other, so a
  wrong choice there costs little.
- **What the rule of 2026-12-21 got wrong** (a pixel divided by its own image with the kernel; the kernel staying
  below 1/4): it kept the kernel in the fog under the 40 cm lamp, behind the prism and in the lit room, where the
  paths from the eye alone leave less error. A bright sample makes its own pixel bright and so counts for little,
  and the bright samples both kinds share (the same paths from the eye bring them to the same pixel and half)
  went missing from both sums: the part of the spread the kernel cannot lower was not counted. Divided by the
  pixels beside it, the lit room's spread is 0.52 where its own pixel gave 0.054 and a long render gives 0.51;
  from 1 to 32 pixels on each side the number is within 10% of the long render's in the eleven scenes then drawn.
- **Why 1.2**: the halves of one render's 8 samples against two seeds' renders, the kernel's spread over the other
  kind's: 1.02 to 1.42 times at 8 samples (median 1.17), 0.85 to 1.60 times against long renders (median 1.22), in
  eight scenes (not the desk, the corridor or the bath).
- **What the choice costs**: 120 to 160 ms at 1280×720 where the kernel stays (8 samples of the paths from the eye
  alone and four read-backs of the judged rows; the time of 4 to 5 samples with the kernel), and 75 ms more where
  it goes, to add the kernel's sums to the image. `caustic_large` at 64 samples, three rounds in turn: 42.2 ms a
  sample against 40.1 told to keep the kernel (before the kernel's paths were aimed group by group; 31.5 ms now).
- **Where it goes**: `caustic_fog_large` takes 22.3 ms a sample over 64 samples (40.5 told to keep the kernel),
  for the errors of the table above; the metal balls' 64 samples take 1.17 s where they took
  2.5 s ("Held-out scenes").
- **Why not under smaller lamps**: under the 10 cm lamp (8·10⁻⁴ sr) and the sun's disc (7·10⁻⁵ sr) the paths from
  the eye alone find the light in 0 to 2 of the judged pixels in 8 samples, so the spread tells nothing.
- The scenes that do not choose have the bits and the times they had: sixteen scenes against the renderer before
  the choice, the same bits in all, the time of a sample +0.2% over them (−1.1% to +2.2%, within the noise).

### The eye's paths alone, and three-gpu-pathtracer

`measure.ts caustics` (1280×720, at most 12 bounces; the error over the floor seen directly around the ball's and
the ring's caustics, against a long render with the light's kernel). Measured with the kernel at 1/16 path and no
photons: the rows of the eye's paths alone and of three-gpu-pathtracer stand, the kernel's own errors are in the
table above.

| A glass ball and a metal ring, a 10 cm lamp, `caustics: false` | 4 samples | 16 | 64 | 256 |
|---|---|---|---|---|
| Floor relMSE | 25.4 | 1.59 | 1.02 | 0.24 |
| Floor relMSE, denoised | 0.0023 | 0.0024 | 0.0018 | 0.0017 |

- three-gpu-pathtracer at 64 samples on that scene: 2.2 s, floor relMSE 1.31.
- **A point light and the sun** throw no caustic at all without the kernel (no path from the eye can find a light
  without a size through glass): the floor is 2% too dark there, and stays so after denoising.
- **Cut glass in the sun:** the bright patches under the glass are not there without the kernel (the mean without
  is 1.5% to 3% under the long render; three-gpu-pathtracer's is 3.2% under, it has none either).
- **After denoising** the caustics the kernel draws stay: the floor's mean is within 0.2% of the long render at 16
  samples (without the kernel 1.9% to 6.6% darker: the denoiser takes the bright dots away with their light).

Pictures: `out/show/caustics/` and `out/show/caustics2/`.

### Dispersion

One wavelength of 255 for a path, with weights that are never negative and average to white; at most 127 bounces.
`measure.ts dispersion`: Khronos' three models of it (320×240) and cut glass (`dispersion_glass`, 640×360), at 128
samples against ours at 2,048 (noise), and ours at 2,048 against three-gpu-pathtracer at 2,048.

| | relMSE at 128 samples | Means of r, g, b over three-gpu-pathtracer's | Red − blue over blocks of 16×16 against three-gpu-pathtracer, % of the mean (between two seeds of ours) |
|---|---|---|---|
| CompareDispersion | 0.47 | 1.0005, 0.9999, 1.0017 | 2.90 (1.60) |
| DispersionTest | 0.035 | 0.9991, 0.9987, 0.9991 | 1.04 (0.62) |
| DragonDispersion | 0.22 | 0.9994, 0.9996, 1.0017 | 2.23 (0.93) |
| `dispersion_glass` | 0.040 | 0.9975, 0.9976, 0.9954 | 3.75 (0.84) |

### Still wrong

- In fog under a 10 cm lamp about 40 pixels stay over the reference by 1 at 256 samples (`caustic_fog_small`
  0.019; the beam took 3 of 43 away).
- A small lamp seen through the prism is noisy where its picture is: `caustic_prism_small` 0.013 and 0.0060 with two
  seeds at 256 samples, with about 165 pixels over the reference by 1; `caustic_prism_tiny` 0.012 and 0.020.
- In fog, under a light without a size, a shaft seen through glass or in a mirror is not drawn.
- `caustic_water_sun_wide` reads 0.9978 over the water (whole image 0.9991) and `caustic_sun_wide` 0.9983 at
  every count.
- Beside the glass ball the light kernel's joined caustic is +2.5% over ±2 pixels (+0.6% over ±40).
- Emitting surfaces above 0.25 sr are not covered ("Tried and not kept").

## Materials and lights, feature by feature

glTF is the reference for what a material means, and `extractScene` reads each of these from three.js. A check
"against TGP" is 512 samples at 640×360 in 40×40 blocks unless it says the long renders (1,024 samples at 1280×720,
80×80 blocks).

The long renders of `measure.ts materials`, ours against TGP's:

| | Shiny balls | Glass balls | Layer balls | Coat balls | Sheen balls | Blend panes | Film balls | Board panels | Brushed balls | Sponza with the materials its file has |
|---|---|---|---|---|---|---|---|---|---|---|
| Mean | +0.01% | −0.14% | +0.02% | −0.45% | −0.11% | −0.005% | +0.04% | −0.001% | −0.02% | +0.03% |
| relMSE | 0.00014 | 0.00096 | 0.00018 | 0.00076 | 0.00056 | 0.00022 | 0.00062 | 0.00008 | 0.00096 | 0.00015 |
| The block furthest off | 0.1% | −2.0% (the thin-walled ball, while a thin wall was one interface) | +0.15% | −11.2% (the coated glass ball; the others within 0.2%) | −10.3% (glass under sheen) and +6.5% (smooth sheen) | 0.16% | +3.7% (the film) | 0.06% | −0.37% | +14.9% (a dark one; half the blocks within 1.0%) |

### No light lost at surfaces

- Metal: the single reflection is scaled up by what a table says is missing between microfacets (Turquin 2019):
  white metal sends back everything. The dielectric's layer gets the same scaling, and the diffuse part under it
  gets exactly what the layer does not reflect of the light from the viewer's side (from the same table), as TGP
  and OpenPBR do.
- Shading normals (smooth meshes, normal textures): a normal that faces away from where the path came is mirrored
  in the true surface, and so is a direction that goes under it. It is exact in the furnace, needs no second random
  walk, and costs one more BSDF evaluation only where the mirrored direction is above the shading horizon. Against
  TGP's bending of the normal it leaves 0.1% on the shiny balls and a few percent on Sponza's bumpiest walls (the
  table above). Bending (Cycles, TGP) and microfacet-based normal mapping (Schüssler 2017) were not built, so
  their speed is not measured.
- `surface: 'mitsuba'` switches all of it off and takes Mitsuba's masking: the Mitsuba comparisons use it.
- **The furnace** (`furnace_all`: white spheres of diffuse, rough metal, smoother metal under white sheen and a
  clear coat, a layered dielectric with a tinted layer of index 1.8, rough solid glass and thin-walled glass over a
  floor whose normal texture tilts it by 64°, under a sky of 1; 256×256): mean 1.0001 at 1,024 samples, every 16×16
  block between 0.9980 and 1.0020, no sample dropped. Drawn as Mitsuba draws surfaces the mean is 0.851.
- The table (32×32 entries over the cosine and the roughness) is within 0.2% of the exact value except at the corner
  of the roughest surface seen head-on (0.35%).
- What it costs where it is used (64 samples at 1280×720, roulette from bounce 2, the shader with all three against
  the shader without, five rounds, medians; rounds spread by 1% to 3%): Sponza base +2.0%, Sponza with its maps
  +8.8%, shiny balls +6.6%, metal balls +5.0%. Time × relMSE did not get worse with it: the paths that now go on
  carry light.

### Texture maps and the dielectric's shiny layer

- The normal texture (its frame made from each triangle's uvs; its x bends the normal along u and its y up the
  image), the metallic-roughness texture, the emissive texture (a textured light is still sampled as a light), and
  glTF's dielectric: a shiny layer over the diffuse part, with the specular factor to weaken it or switch it off.
- The layer reflects head-on what Fresnel gives for the material's index of refraction (4% for 1.5), times
  `specularColor`, never above 1, times the specular factor; at grazing angles the specular factor alone, by
  Schlick's formula. The diffuse part under it gets, colour by colour, what the layer does not reflect.
- The lights are found alike by sampling them, by scattering into them and by both (`pathtracer.test.ts`).
- Sponza with its maps has 69 textures (color, normal, roughness with metalness); every texture takes a layer as
  large as the largest ("Memory").
- Against TGP, layer balls (five indices from 1.2 to 2.4 and five tints): mean +0.02%, every block within 0.26% for
  r, g and b alike (two seeds of ours: 0.22%).

### A clear coat

- `clearcoat` and `clearcoatRoughness`: a layer of its own roughness over everything else, 4% head-on times its
  strength. What is under it gets what the coat does not reflect of the light from the viewer's side; the coat is
  picked for a sample by what it reflects against the brightness of what is under it.
- Against TGP, coat balls (the coat over black, red, gold, blue at half strength and glass, and from smooth to rough
  over grey): every block within 0.6% but those of the coated glass ball.
- **Coated glass is 2% to 11% darker in ours, on purpose.** TGP adds the coat's reflection and lets the light
  through the glass as if there were no coat, so coated glass gives back more light than it gets. In ours what the
  coat reflects is taken from what goes through.
- The sampling test (`pathtracer.test.ts`): the density a direction is drawn with is the one reported, and a coat
  over white gives back between 99% and 101% of the light.
- The coat's own normal, against Cycles: ClearCoatCarPaint 0.27, ClearcoatWicker 3.79 (% beyond noise).

### Glass

- Solid glass: a rough boundary between two indices (Walter 2007) with Fresnel's exact formula on both sides, total
  reflection inside, and Beer's law along the way through (`attenuationColor`, `attenuationDistance`). Each crossing
  tints by the square root of the base color, so a ball tints once (as Cycles and TGP have it). A material's
  `transmission` is the share of its dielectric part that is glass in place of the diffuse part under the shiny
  layer.
- **Thin-walled glass is a slab of two interfaces** (three.js: thickness 0 and no attenuation distance): light
  crosses without bending. A thin wall lets through (1 − F)/(1 + F) and reflects 2F/(1 + F), every bounce inside
  summed, as Cycles' thin wall; tinted, rough and filmed thin glass follow Cycles' formulas too. glTF and
  three-gpu-pathtracer count one interface (1 − F). It holds for the eye's paths, the light's kernel, panes and the
  shadow rays through them, and the gather.
- Neither loses light: solid glass is scaled by a second table (cosine × roughness × index, from outside and from
  inside), a thin wall by the first table at each of its two roughnesses. The furnace has both: 1.000119.
- A shadow ray stops at glass, in TGP too, but for a pane ("Caustics"): what lies behind glass is lit by the paths
  that cross it, by the light's kernel and by the photons. The roulette judges a path inside glass by the weight it
  will have outside (inside it is smaller by the index squared), which keeps a path from being ended for being
  inside.
- Not done: glass ignores the specular factor; a ball of glass inside another medium takes the indices as if in
  air.
- Against Mitsuba (`glass_lit`: a ball of rough solid glass, index 1.5, over a white floor under a lamp and a dim
  sky; Mitsuba's `roughdielectric`): the row in "Accuracy". The CPU reference does not draw glass (it holds the
  formulas only): whole scenes with glass are checked against Mitsuba on the GPU.
- Against TGP on the glass balls (front row: solid and clear, roughness 0 to 0.8; back row: the index of water,
  attenuation, a tinted rough ball, a thin-walled ball, half glass over red), measured while a thin wall was one
  interface: the means are 0.16% apart; in 40×40 blocks half are within 0.03%, the balls within 1%. Known
  differences: TGP takes Schlick's formula for the reflection from outside, ours Fresnel's. With the slab most of
  Khronos' models stay within 0.1% to 0.6% of TGP in the mean; LightsPunctualLamp is 0.916 of it.
- Against Cycles, % beyond noise (`measure.ts khronosCycles` and `media`), with the slab:

| | Blocks beyond noise |
|---|---|
| `pane_room` (worst block −0.6%) | 0.05 |
| `fog_pane` (worst block +1.8%) | 0.32 |
| LightsPunctualLamp | 2.49 |
| CarConcept | 1.75 |
| CompareVolume | 1.37 |
| TransmissionThinwallTestGrid | 0.68 |
| CompareTransmission | 0.00 |
| CompareIor | 0.00 |
| TransmissionRoughnessTest (its sample of index 1.0 is thin for us, solid in Cycles) | 2.30 |
| SunglassesKhronos (a film on glass: another formula in Cycles) | 13.78 |

### The editor's frosted glass and jade

The scene editor's two presets as a ball, a knot and a slab on a grey floor before a striped wall (`preset_…`):
frosted glass (roughness 0.3) and jade (glass of roughness 0.2 that scatters green inside), under an even sky,
under a 10 cm lamp and a dim sky, and under the sun and a dim sky. `measure.ts caustics2 --counts=16,64,256
--scenes=preset_…`, 1280×720, at most 12 bounces, the cache of light off, against the eye's paths alone (the full
renderer here: neither is a link) at 16,384 samples, the sky at 8,192; measured 2026-12-21. relMSE on the whole
image, and at 256 samples on the floor around them; time for a sample at 64:

| | 16 samples | 64 | 256 | The floor around them, 256 | The reference's own error | ms a sample |
|---|---|---|---|---|---|---|
| Frosted glass, sky | 0.011 | 0.0026 | 6.4·10⁻⁴ | 0.0015 | 1.9·10⁻⁵ | 11.2 |
| Frosted glass, 10 cm lamp | 0.752 | 0.211 | 0.051 | 0.206 | 6.8·10⁻⁴ | 18.1 |
| Frosted glass, sun | 0.291 | 0.074 | 0.019 | 0.084 | 2.7·10⁻⁴ | 18.5 |
| Jade, sky | 0.014 | 0.0032 | 7.9·10⁻⁴ | 0.0020 | 2.4·10⁻⁵ | 17.2 |
| Jade, 10 cm lamp | 3.81 | 0.961 | 0.263 | 0.781 | 0.0030 | 25.0 |
| Jade, sun | 2.75 | 0.800 | 0.187 | 0.557 | 0.0022 | 25.1 |

- Under the sky both are as any scene. Under a small light the jade is 300 times noisier and the frosted glass 80
  times, as single bright pixels all over the picture: 1% of the pixels hold 94% of the jade's error and 83% of the
  frosted glass's, and green, which the jade scatters most, is the noisiest (red 0.174, green 0.391, blue 0.225
  under the lamp).
- The cause is how narrowly the boundary lets light through. A path inside the glass meets the boundary from a
  direction that the scattering, or the facets where it came in, chose; the lamp is found from there only when the
  boundary's facets bend that direction onto it, which is seldom and then counts for much. The jade's scene with
  only its roughness changed, the noise of 256 samples (two seeds, over the preset's reference): roughness 0.05
  2.8, 0.2 0.26, 0.35 0.031, 0.5 0.011, 1 0.008. The same shapes opaque and shiny at roughness 0.2: 0.002, so it is
  not what they reflect.
- The cache of light measures itself here and stays off (`kept: false`: 0.94 to 0.96 of the noise for 0.97 of the
  work), so the picture with the default options is the same.
- Frosted glass as a link does not pay ("Tried and not kept"). For the jade no change within "What an image may
  change" is known ("Not tried, and why").

### The sky as a picture

- An environment map (`scene.environmentMap`: width, height, linear RGB as floats), equirectangular as three.js
  lays it out, lighting the scene and seen behind it; `scene.environment` multiplies it. A background apart from
  the light and a turned sky are read (three.js's `background`, `environmentRotation`).
- Sampled by what it has above its mean brightness: a row is picked by its share of that (with the sine of its
  height), then a column in the row, by two tables of running sums. A texel's brightness is spread over its
  neighbours as the bilinear lookup spreads it. Combined with the direction the surface scatters into by the power
  heuristic, as an emitting triangle is: the scattered directions bring the light of the texels at or below the
  mean, which are never picked. An even sky is not picked from at all and costs no shadow ray.
- Which of the sky and the emitting triangles a point on a light is looked for in is drawn by the light each sends
  into the scene (the sky: what it has above its mean, through the disc the scene's sphere shows it).
- Stored with the tables as 32 bits a texel (9 bits a color, 5 for a shared exponent). Values above 65,408 are cut
  off. A 2048×1024 map takes 16 MiB with its sums.
- Against Mitsuba (`sky_lit`: a rough metal ball over a white floor under a sky with a sun 2,000 times as bright
  as the sky, 1024×512; Mitsuba's `envmap`): the row in "Accuracy". No direction is placed in another texel.
- Against TGP on the sky balls (ten balls: diffuse, metal from roughness 0.15 to 0.8, shiny, glass, on a shiny
  floor): the long renders' means are 0.03% apart, 80×80 blocks within 1.1%.
- Straight up has no angle around, and `atan2(0, 0)` is not a number on this GPU (a diffuse floor scatters exactly
  along its normal once in 17 million samples): 0 samples are dropped for it.
- The app's sky of a clear day (`src/lib/scene/atmosphere.ts`, 1,024 texels wide, its sun a light of its own and
  not in the picture) is not a lamp of the light's kernel at any height of the sun: its brightest radiance is 2.7
  times its mean with the sun at 80°, 5.1 at 40°, 44 at 7° and 49 at 3°, under the 100 from which a picture counts
  as having a sun. Its table takes 0.09 s.

### Lights without a size

- Point, spot and directional lights (`scene.lights`), with three.js's numbers: a point or spot light's intensity
  in candela falling by the square of the distance (never taken under 0.1 of a unit, and fading to nothing at the
  light's range where it has one), a spot's cone with an edge that fades by a smoothstep on the cosine, a
  directional light's color × intensity as what arrives on a surface facing it. No ray sees a point or a spot
  light: it lights surfaces, and a mirror shows nothing of it. A directional light has the sun's size (a disc 0.53°
  across; `extractScene`'s `sunAngle` for another, 0 for none): a ray that meets nothing on its way to the disc
  sees it, so the camera, a mirror and glass show it.
- At each point of a path one of them is picked by what each sends to that point (its light there, times the
  cosine on an opaque surface), with one shadow ray; that is beside the ray to an emitting triangle or the sky, not
  in place of it. Every light is looked at for each pick: fine for the handful a scene has, not for hundreds.
- Not done: a decay other than 2; a spot light's radius and IES profile (TGP has them).
- Against Mitsuba (`lamps_lit`: a rough metal ball over a white floor under a dim sky, a point light, a spot light
  with a hard edge and a directional light; Mitsuba's `point`, `spot` and `directional`): the row in "Accuracy".
- Against TGP on the lamp balls (the sky balls' ten balls, the glass at roughness 0.3, under a warm point light, a
  spot light with a fading edge and a directional light): the long renders' means are 0.01% apart.

### Anisotropy

- `anisotropy` and `anisotropyRotation`: the facets are rougher along one direction on the surface (the texture's
  u, turned by the angle). Along it their α is roughness² carried towards 1 by anisotropy², across it roughness²,
  as three.js and TGP have it. For the metal, the dielectric's layer and solid glass (reflected and let through);
  not the clear coat, not a thin wall's way through.
- Against TGP (`brushed_balls`: steel with an anisotropy from 0.2 to 1; the direction turned by 0.8 and by a
  quarter turn; gold, a red dielectric and solid glass): every block within 0.6%; the long renders, every 80×80
  block within 0.37%.
- **Light is not kept exactly here, in ours as in TGP.** The tables that give back the light lost between facets
  hold one roughness; with two α they are read, as TGP reads its own, at the roughness whose α² is the mean of the
  two squared. Worked out for a white metal: with α of 0.3 and 0.6 it gives back 92% to 106% of the light by the
  direction it is seen from; with 0.2 and 0.7, 88% to 107%; at the far end (0.09 and 1) 79% to 110%. A table for
  two α would keep it exactly; it would have four axes.

### Where a texture is placed, and the sets of uvs

- `transform` on a texture: the six numbers that take a point's (u, v) to where the texture is read (repeat,
  offset, a turn about a centre). `extractScene` makes them as three.js does from a texture's offset, repeat,
  rotation and center, or takes its matrix. A normal texture's frame turns with it.
- Against TGP (`board_panels`: a board of squares with two coloured corners, on the floor repeated 6 by 6 and
  turned by 0.3, and on three panels as it is, repeated 2 by 3 with an offset, turned by 0.8 about its middle):
  every block within 0.24%; the long renders, every 80×80 block within 0.06%.
- A turned normal texture is not in a scene measured against TGP.
- A second set of uvs and vertex colours are read (against Cycles: BoxInterleaved 0.07, MultiUVTest 0.08 % beyond
  noise). A texture that asks for a third set is refused.

### Iridescence

- `iridescence`, `iridescenceIor` and `iridescenceThickness`: a thin film over the surface that colours what the
  metal and the dielectric's layer reflect, by the angle (Belcour & Barla 2017, the formula three.js and TGP have).
- **Ours works the film out once at a point, for the direction it is seen from**, and puts the result in the place
  of what the surface reflects head-on, as three.js does. The rest of the surface's formulas are unchanged, so it
  still loses no light. **TGP works the film out for each facet** and dims the surface under the layer by the
  brightest of the film's three colours. On a smooth surface the two are the same thing. On a rough one the colours
  differ a little. One more difference: ours keeps Schlick's rise towards grazing angles, so where the film
  reflects less than that rise ours is brighter.
- Against TGP (`film_balls`: films from 150 to 750 nm over smooth black; a 400 nm film over smooth silver, over
  rough gold, at half strength over red, with an index of 1.8, over rough grey): mean +0.04%; most blocks within 2%
  in r, g and b; the thinnest film (150 nm) 3% to 9% brighter in red, the film over rough gold up to 5% less blue.

### Surfaces that are partly there (glTF's BLEND)

- `blend` on a material. Its alpha (the material's times its texture's) is the share of rays the surface is there
  for; for the rest it is not there, shadow rays included, so over many samples what is behind shows through by
  1 − alpha. It is decided where a ray meets the triangle, in the search for the hit, as the alpha cutoff is: one
  random number for the ray and the triangle. Going through costs no bounce and no extra pass over the paths.
- TGP dims a shadow ray by 1 − alpha for each such surface it crosses; ours lets it through or stops it. The mean is
  the same; ours is noisier in such shadows (relMSE 0.0022 against TGP's 0.0018 at 64 samples) and still ahead in
  time × relMSE (1.16 against 3.7).
- Against TGP (`blend_panes`: three panes a quarter, a half and three quarters there, one behind the other, two
  balls behind them, two balls that are partly there in front): mean −0.001%, every block within 0.6%; the long
  renders, every 80×80 block within 0.16%.

### Sheen

- `sheenColor` and `sheenRoughness`: the glow of a cloth's fibres where light skims the surface, over the surface
  and under the clear coat. The lobe is the one three.js and TGP have ("Charlie", Estevez & Kulla 2017, with their
  numbers). Ours picks the sheen with a cosine-weighted direction by the share it reflects.
- **Ours takes from the surface under it what the sheen reflects, by a table of the lobe's own albedo** (a third
  number in the table the facets have, for the view direction and the sheen's roughness; for a tinted sheen the
  brightest of its three). White sheen over a white surface gives back all the light: the furnace holds. Where the
  lobe alone would reflect more than all the light (smooth sheen at grazing angles), ours scales it down to all of
  it.
- **TGP (as three.js) takes a fitted formula's value, and the smaller of what it gives for the view direction and
  for the light's.** The fit is up to 0.07 off the lobe's albedo either way (0.2 off for a smooth sheen seen
  head-on), and taking the smaller of the two darkens the surface under the sheen further. So TGP's sheen balls
  lose light: ours are 1% to 6% brighter (the 6% on the smoothest sheen).
- **Glass under sheen is 3% to 10% darker in ours**, as glass under a coat is: TGP lets the light through the glass
  as if there were no sheen.
- The sampling test: the density is the one reported; white sheen over white gives back 98% to 101% (the table is
  weighed between its entries).
- TGP's noise on the sheen balls: it does not pick directions by the sheen, and single pixels come out hundreds of
  times too bright (one of 787 where the long render's brightest is 50). One run of 64 samples had relMSE 0.0038
  (0.0029 without its ten worst pixels), the run `measure.ts` made 4.5. Ours: relMSE 0.0012.

### One side or two, light from both sides, and rectangles of light

- `side` on a material: the one side it has. For a ray that meets the other side the surface is not there, and
  that holds for every ray, a shadow ray too. `emitsBothWays`: emission leaves the back too. `extractScene` reads
  three.js's `side`: FrontSide and BackSide become one side (solid glass keeps both: light has to come out of it,
  and TGP does the same), and a surface emits on every side it has, as in three.js.
- `scene.areaLights`: a rectangle of light that is light only, as three.js's RectAreaLight is in TGP and as
  Cycles's area lamp is. It is no surface: the camera does not see it, every ray crosses it (shadow rays too), and
  a path that crosses it from the side it shines to takes its light, weighed against finding that point from the
  path's last point. Crossings are found by testing each segment of a path against every such light, which suits a
  few of them. A panel that glows and can be seen is a mesh with an emissive material.
- **A shadow ray and a surface's missing side**, where ours differs from TGP on purpose. In TGP a shadow ray stops
  at a one-sided surface from either side, while the path's own ray goes through from the side that is not there.
  So how much light crosses such a surface depends on which of the two found it. In ours no ray sees the missing
  side. Where shadow rays cross missing sides the two differ: the ground outside a room with one-sided walls was
  20% to 47% brighter in ours, lit through the walls by the lamp inside; the shadow of a ball with its front side
  only, a third there, 7% to 13% brighter.
- Not done: TGP's `visibleToCameraRays` (a light the camera does see) and its round area light.
- Against TGP (`open_room`: a room whose walls have their inner side only, seen from outside through the near
  wall; inside a rectangle of light hanging under the ceiling, a panel that emits both ways, a screen with one side
  that the camera sees only in a metal ball, and two balls; no shadow ray crosses a missing side): mean +0.01%,
  every block within 0.6% (two seeds of ours: within 0.3%; TGP is the noisier). Long renders: mean +0.01%, every
  80×80 block within 0.2%, relMSE between them 0.0005.
- The side test is one multiplication and a comparison for each triangle a ray would hit (`det × side < 0`). Where
  a material has one side or a light emits both ways, which is most scenes from three.js, it costs 1.9% to 2.9%
  (shiny balls +1.9%, metal balls +2.0%, Sponza with its maps +2.9%).

### Every Khronos sample model, three.js scenes, a lens, volumes

`measure.ts khronos` (each model drawn, beside three-gpu-pathtracer with `--tgp`), `measure.ts khronosCycles` (each
model against Blender 5.3's Cycles: the same camera and sky, 320×240, 256 samples, two seeds each, at most 8
bounces; the distance is how far 16×16 blocks are apart beyond what the two seeds' noise explains, in % of the
mean), `measure.ts media` (our own scenes of a medium against Cycles). The models are Khronos' glTF-Sample-Assets,
fetched by `assets.ts` and kept out of git. Measured 2026-12-15; the models with glass again after thin-walled
glass became a slab (the table under "Glass").

- **None refused.** All 157 models are drawn. Skinned and morphed meshes are drawn in the pose they stand in;
  an InstancedMesh as its copies, with their colours.
- **Not drawn:** points and lines (three-gpu-pathtracer and Cycles leave them out too); KHR_materials_retroreflection
  (TrafficCone is drawn without it; no reference draws it); a linear three.js `Fog` (no medium behaves so); a sky or
  background given as a cube or PMREM texture (the colour is used); `backgroundBlurriness`.
- **Against Cycles**, 154 models (Blender's importer cannot read three: CubeVisibility, LightVisibility,
  AnimationPointerUVs):

| Blocks beyond noise | Models at or under it |
|---|---|
| 0.5% | 72 |
| 1% | 86 |
| 2% | 107 |
| 5% | 130 |
| 10% | 146 |

- **Where the two are far apart, and why** (the model, % beyond noise):
  - Cycles or Blender's importer is not a reference there: iridescence (another formula for the film:
    CompareIridescence 27.3, SunglassesKhronos 13.78, IridescenceMetallicSpheres 10.0), anisotropy (another mapping
    of strength to the two roughnesses: CompareAnisotropy 11.9, AnisotropyStrengthTest 11.5, AnisotropyDiscTest
    11.1, AnisotropyBarnLamp 8.6, CarbonFibre 8.1), sheen (microfibre against glTF's Charlie: ToyCar 10.1,
    ChairDamaskPurplegold 9.9, CompareSheen 8.9, SheenWoodLeatherSofa 7.1), KHR_node_visibility and the strength
    texture of scattering, neither read when this was measured (NodeVisibilityTest 27.1, ScatterStrength 11.3),
    morphed normals (MorphPrimitivesTest 4.1), meshopt's colours (MeshoptCubeTest 5.0).
  - Ours differs by choice: where a normal map turns the shading normal far from the surface's, ours loses no light
    and Cycles does (NormalTangentMirrorTest 6.2, NormalTangentTest 5.0, CompareAlphaCoverage 6.1, MandarinOrange
    6.2: ours 2% to 4% brighter).
  - Not explained: VirtualCity 5.2 (rims of the towers), PrimitiveModeNormalsTest 5.2 (besides its points and
    lines).
- **Drawn as Cycles draws them** (% beyond noise): unlit materials (UnlitTest 0.006), specular-glossiness
  (SpecGlossVsMetalRough 1.3), coloured rough metal's further bounces between facets, diffuse transmission
  (DiffuseTransmissionTest 0.46, Teacup 3.1, Plant 0.86). Textures are read through WebGL2, exact, where a 2D canvas
  loses colour under low alpha.
- **Beyond glTF**, each against a Cycles scene made for it:

| | Against Cycles |
|---|---|
| A thin lens (`Camera.lensRadius`, `focusDistance`; three-gpu-pathtracer's PhysicalCamera is read) | 0.04% beyond noise |
| A background apart from the light; a turned sky (three.js's `background`, `environmentRotation`) | 0.00% against the scene turned the other way |
| Scattering inside a solid (`medium_ball`, 512 samples) | ratio 1.0001, 0% beyond noise |
| Fog that fills the scene's box (`fog_room`, 1,024 samples; three.js's FogExp2) | ratio 1.002, 0.32% beyond noise |
| Diffuse transmission and scattering walls in a furnace (`far_furnace`) | mean 1.0001, blocks 0.9986 to 1.0030 |

- **Limits of what is drawn:**
  - Scattering solids: no light is looked for inside the medium, so dense media are grainy (256 samples show it);
    an object inside the medium is reached as through clear space; scattering events do not count as bounces (at
    most 1,024 between two surfaces).
  - Diffuse transmission: shadow rays do not pass such a surface; what lies behind a leaf is lit by paths that
    cross it.
  - Fog: ends at the scene's box grown by 1% of its diagonal (light from the sky must get in); three.js's
    exp(−(density·d)²) is drawn as exp(−density·d); the fog gathers no photons, so under a light without a size
    a shaft of light seen through glass or in a mirror is not drawn.

### What a feature costs a scene that does not use it

Each feature is behind an override constant (a bit of `FEATURES`), set from what the scene uses when the kernels
are made: a scene without it runs kernels without it. Time for a sample, the shader with the feature against the
one before it, 64 samples at 1280×720, six runs each way (rounds of one variant spread by 0.5% to 1.5%):

| Feature | Cornell box | Shiny balls | Metal balls | Sponza, base | Sponza with its maps |
|---|---|---|---|---|---|
| Texture maps and the shiny layer | −1.0% | | | +0.9% | |
| Glass | +0.1% | +0.3% | −0.2% | +0.1% | −0.1% |
| The sky as a picture | 0.0% | −4.4% (why is not known: no code that runs for it changed) | +0.4% | +1.4% | +0.1% |
| Lights without a size | +0.2% | 0.0% | +0.1% | 0.0% | 0.0% |
| The layer's index and colour, a clear coat | −0.1% | +1.1% (the layer is worked out for r, g and b) | −0.7% | | −0.2% |
| Anisotropy | 0.0% | +0.4% | | | +0.1% |
| Where a texture is placed | −0.4% | −0.6% | | | 0.0% |
| Iridescence | 0.0% | −0.2% | | | +0.1% |
| BLEND | +0.2% | 0.0% | | | 0.0% |
| Sheen | −0.5% | −0.7% | | | 0.0% |
| Rectangles of light | 0.0% | −0.1% | | | −0.1% |

- Diffuse transmission, scattering, dispersion, fog, the lens, the background, the turned sky, the coat's normal
  and the film on glass: the bench's 16 scenes keep their bits (`bench.ts`, 5 runs each, each scene rendered by the
  renderer before and after in one page); the time for a sample is +0.4% as a geometric mean, single scenes −1.2%
  to +2.8%, which is what two takes of one build differ by.
- The light's kernel and the photons: nothing where they have nothing to do ("Caustics").
- What only a comparison asks for (surfaces as Mitsuba draws them, independent random numbers) is behind an override
  constant of its own (`COMPARING`), set from the options when the kernels are made. Read from the uniform block at
  each of their twenty places, the two cost a sample 1.6% as a geometric mean: without that, glass balls −2.1%, lamp
  balls −3.3%, shiny balls −1.0%, coat balls −0.4%, the open room −1.3%, sky balls −1.5% (64 samples at 1280×720,
  three runs each way in turns, the medians). The images moved in the last bits, as with any change of what is
  compiled: 8,114 to 272,103 of 921,600 pixels differ, 46 of them by over 1e-6 of their value and none by over 1e-2,
  the means by at most 3.1e-8 %. `measure.ts probe` finds the shader's surfaces as near TypeScript's as before, each
  kind from the kernel built for it.
- **One scene, one shader, the same bits.** The same scene always gets the same kernels, so everything under "The
  same bits" holds. A scene drawn by kernels with every feature built in (`features: 'all'`) is not the same bits
  as by its own: no feature's code runs for it; the compiler rounds the rest differently once the code is there.
  Of 262,144 numbers (`measure.ts determinism`, 2026-12-17): the Cornell box 50,785 differ, by at most 4.0e-7 of
  their value, the mean by −3.1e-8 %; with textures 54,505, 4.8e-7 and −1.8e-8 %; `materials` 39,480, 6.2e-4 and
  +1.1e-7 %. A scene that gains a feature may change in the last bits everywhere; a difference no person can see
  is no reason to give up speed.

## Memory

- The pool of paths: 34 MB of paths (64 bytes a path) and 50 MB of what the kernels leave for each other (96 bytes
  a path) for the pool's 524,288 paths, whatever the image's size, and 8 MB for a step's two lines, whatever the
  pool's size (the table below is of before the lines: 8 MiB more now). "The pool of paths" has what still grows with
  the image, and the largest image a buffer of the default limits holds.
- The peak of the GPU's buffers at 1,280×720 (`measure.ts cache`, 2026-12-17, without the cache; the page reads the
  image back there):

| Scene | Peak, MiB |
|---|---|
| Textured panels | 108 |
| Dark rooms | 108 |
| Open room | 109 |
| Panes that are partly there | 109 |
| Coat balls | 111 |
| Shiny balls | 113 |
| Glass balls | 114 |
| Field of instances | 158 |
| Caustics: the sun | 180 |
| Caustics: a small lamp | 181 |
| Caustics: water over the floor | 182 |
| Lamp balls | 185 |
| Sky balls | 189 |
| Sponza, plain surfaces | 421 |
| Sponza with its maps | 421 |

- The cache of light: 72 MiB more at the peak while the cache stays, 44 to 58 MiB where it went ("The cache of
  light").
- Caustics: the light's kernel's sums (32 bytes a pixel), its photons (18 bytes a pixel) and the photons' grid of
  1.77 million slots. A render that chooses whether the kernel stays holds a copy of the image (16 bytes a pixel)
  and of the cache's cells while it chooses; where the kernel goes, its sums and photons are freed.
- Textures: every texture takes a layer as large as the largest (Sponza with its maps: 69 textures). A picture of
  the sky of 2048×1024 takes 16 MiB with its sums.
- Beside TGP and MU, measured 2026-12-13 and 14 with a path for every pixel at 64 bytes, not again with the pool:
  Cornell box at 1280×720 70 MiB against TGP's 308 and MU's 127; Sponza (`sponza_base`) 203 MiB against 450 and 253.

## The same bits

Cornell box, 256×256, 64 samples (`measure.ts determinism`, 2026-12-23). Each of these gives the image of the
first run bit for bit, on the same machine and browser:

- a second run
- in a worker, with an OffscreenCanvas
- slices of 4,096 paths; a path for every pixel and the whole pool a dispatch; pools of 10,000 and of 1,024 paths;
  a pool of 7,777 paths with slices of 1,024; a time budget of 2 ms
- stopped after 5 passes, read back, and gone on in a new device
- stopped on the way to 32 samples (after 5 passes, and after 40) and then taken to 64
- reached 16 samples at a time; reached 5 samples at a time with a pool of 10,000 paths
- reached 1 sample at a time (its paths in a line); 3 at a time in slices of 4,096 paths; 2 at a time with a pool of
  7,777 paths in slices of 1,024
- limits faked down to the defaults
- the scenes with textures and with maps and the shiny layer (`materials`), cut up differently

Another seed gives another image.

- With the cache of light, with the cache chosen by the render (a scene where it stays and one where it goes), with
  the light's kernel chosen by the render (a scene where it stays and one where it goes), with the photons
  gathered (`caustic_water`), with the light's kernel in fog (`caustic_fog_small`) and with photons of near
  wavelengths (`caustic_prism_sky`): the same bits in every such comparison of the section. "The cache of light"
  and "Caustics" say which.
- The seed is an argument (`RenderOptions.seed`). TGP and MU take none.
- The order of the paths in the shadow kernel's line, and of the slots in a step's line, is not the same run to
  run; a path's result does not depend on it.
- The denoiser's guides and the denoised image, made twice: the same bits ("Denoising").
- Kernels with every feature built in give other last bits than a scene's own kernels ("What a feature costs a
  scene that does not use it").

## Other engines, the default limits, a phone

| | WebKit 27.2 | Chromium without a GPU (SwiftShader), 64×64 |
|---|---|---|
| Shader against TypeScript | as Chromium | BSDF sampling within 1.3e-3; one sample differs in 76 of 4,096 pixels (2%) |
| Second run, in a worker, cut up differently, stopped and gone on | same bits | same bits |
| Dropped, cut off | 0, 0 | 0, 0 |

- The default limits: the renderer asks for no optional feature, and for no limit above the defaults but the size
  of a buffer, which it takes as large as the device offers. Its kernels use all 8 storage buffers of a shader
  stage. With the limits and features faked down to the defaults: the same bits
  (above), and 26.9 ms a sample on the Cornell box at 1280×720 against 26.5 without the faking (`measure.ts limits`;
  both of 2026-12-13 and 14, with a path for every pixel).
- Unverified on real devices: no phone has drawn it. `trial/phone.html` is the page for that (README.md); until
  then WebKit on the Mac is the check.
- Other GPUs: every time here is of one Apple GPU.

## The pool of paths, and how the work is cut up (time and memory only; the image is the same)

The kernels hold a fixed number of paths, 524,288 unless the schedule says otherwise (`Schedule.poolPaths`): 34 MB
of paths and 50 MB of what the kernels leave for each other, whatever the image's size, and 8 MB for a step's two
lines, whatever the pool's. A group of 64 threads has
one 8×8 block of pixels at a time and takes the next when all the block's pixels have their samples (the kernel
`plan`, once a pass). Before, a render held a path for every pixel, up to the 1.4 million a buffer of the default
limits holds: 147 MB at 1,280×720, 224 MB at 3,840×2,160.

ms a sample by the paths of the pool (16 samples at 1,280×720, median of 3; 8 samples at 3,840×2,160, the faster
of 2), and the peak of the GPU's buffers. One session, the form before measured in it:

| | 65,536 | 131,072 | 262,144 | 524,288 | 1,048,576 | before: a path for every pixel |
|---|---|---|---|---|---|---|
| The textured panels, 1,280×720 | 5.57 | 4.59 | 4.43 | 4.61 | 4.85 | 5.08 |
| The glass balls | 20.5 | 17.2 | 16.3 | 16.3 | 16.7 | 17.3 |
| The sky balls (with the light's kernel, before its paths were aimed group by group) | 63.4 | 57.0 | 56.4 | 55.5 | 53.8 | 55.5 |
| Sponza | 37.1 | 32.0 | 29.7 | 28.2 | 27.7 | 27.6 |
| The peak, the textured panels | 24 MiB | 34 MiB | 54 MiB | 94 MiB | 155 MiB | 155 MiB |
| The textured panels, 3,840×2,160 | | | 37.4 | 39.2 | 38.0 | 42.2 |
| The glass balls | | | 143.8 | 138.5 | 136.1 | 144.6 |
| Sponza | | | 253.1 | 240.7 | 232.3 | 239.1 |
| The peak, the textured panels | | | 167 MiB | 207 MiB | 287 MiB | 340 MiB |

- **The default, 524,288 paths**: Sponza takes 2% longer than with a path for every pixel at 1,280×720 and 1% at
  3,840×2,160; the other scenes take 0% to 10% less. Half as many paths take 6% longer in Sponza (long walks
  through the trees), a quarter 14%, an eighth 32%.
- **How the passes go to the GPU.** In lists of commands about the time budget long (30 ms), four lists before the
  counters are read back; as many passes as the last step took for as many samples, and one more, which finds no
  work left; where those were too few, an eighth more at a time (as many again took the glass balls at
  3,840×2,160, a sample a step, 124.8 ms a sample, not 121.5). Measured: a list for each pass takes 1.5% to 5% longer; a read-back for each list 2% to 3% longer
  than one for four (the GPU has no work for most of a millisecond); a pass that finds no work costs about 50 µs.
- **A step of one sample keeps its paths in a line**: its slots soon have no work left (a path ends, and the
  slot waits for its block's last), so the first two kernels go along a line of the slots with work, which the
  second kernel writes for the next pass; a pass has no threads without work. The same bits. A scene with the
  light's kernel takes every sample as a step of its own: the bench's five take 6% to 19% less ("Time for a
  sample"). Samples reached one at a time, ms a sample without the line → with it (2026-12-23, each step ends with
  a read-back):

| | without | with |
|---|---|---|
| Sponza with its maps, 1,280×720 | 25.2 | 20.0 |
| The glass balls | 23.5 | 16.8 |
| The open room | 14.1 | 10.2 |
| The shiny balls | 11.2 | 10.1 |
| The textured panels | 5.54 | 5.30 |
| The glass balls, a pool of 131,072 paths | 27.5 | 22.0 |
| Sponza with its maps, a pool of 131,072 paths | 29.2 | 23.5 |
| The water's caustic, a pool of 131,072 paths | 42.2 | 34.5 |
| The textured panels, a pool of 65,536 paths | 6.91 | 6.98 |
| The glass balls, 3,840×2,160 | 181.5 | 121.5 |
| Sponza with its maps, 3,840×2,160 | 201.6 | 153.1 |
| The textured panels, 3,840×2,160 | 40.5 | 38.8 |
| The small lamp's caustic, 2,560×1,440 | 100.1 | 86.0 |

- **A step of more samples goes over every slot**: nearly every slot has work until the step's end, and the line's
  order costs more than its few threads without work ("Tried and not kept" has two to eight samples a step).
- **Within a step** the blocks are finished one after another, so a render stopped part-way has pixels with
  different numbers of samples. A caller that shows the image as it gathers asks for a few samples at a time:
  between two calls every pixel has the same number.
- **The wait for the first two samples** in a new page, compiling included: the textured panels 59 ms, the glass
  balls 111 ms, the sky balls 372 ms, the small lamp's caustic 257 ms. As before within its spread (back to back,
  twice each: the glass balls 120 and 123 ms against 122 and 112, the caustic 272 and 258 against 267 and 311,
  the sky balls 387 and 382 against 386 and 363).
- **What still grows with the image**: the image's sums, 16 bytes a pixel (133 MB at 3,840×2,160; a buffer of the
  default limits holds 8.3 million pixels); where the light's kernel works, its sums (32 bytes a pixel) and its
  photons (18 bytes a pixel). A render with caustics at 3,840×2,160 is refused where a buffer holds the default
  128 MiB: its sums are 265 MB.
- **Unverified**: other GPUs. A smaller one may do as well with a smaller pool; no phone has run it.
- The Cornell box, 1,280×720, ms a sample, median of 3 (`measure.ts schedule`): the default 17.3; a pool of 65,536
  paths 21.3, of 131,072 18.4, of 262,144 18.1; a path for every pixel 19.2; the default pool in slices of 65,536
  paths 27.1.

## Tried and not kept

One row for each idea that was measured and dropped or replaced, so that nobody tries it again without a new
reason. A row's numbers are of the code as it was when the idea was tried. Times are of the bench unless a row says
otherwise; "+" is slower. The caustics' numbers are region or floor relMSE at 1280×720, as "Caustics" has them.

| Area | What | The number that decided | Why not |
|---|---|---|---|
| Speed | One kernel for the whole segment (walk, surface, shadow walk together) | slower than the three kernels in fourteen of the sixteen scenes (+7% to +84%, +33% over the scenes), level in two (the textured panels +1%, the field of instances +4%); without its shading code it traced camera rays 23% faster (4.8 against 6.2 ms a sample on Sponza) | the size of a kernel costs traversal speed |
| Speed | Timing the one kernel and the three at a render's start and keeping the faster | chose the three in every scene; took 0% to 23% of a short render (the textured panels: 5.75 ms a sample, 4.52 without it) | no scene to win; under a picture of the sky the two forms differed in the last bit of 1 to 7 pixels of 65,536, so two runs could differ |
| Speed | All paths in the third kernel, not only those with a way to follow, packed into a line | the packed line takes 8% less time | its groups of threads are full of work or have none |
| Speed | Groups of 16 or of 256 threads | 16 takes 45% longer than 64, 256 takes 5% longer; the same bits | 64 stays; a choice by timing would need the kernels compiled once for each size and is not built |
| Speed | Paths kept in rows, or shuffled, not block by block of 8×8 pixels | a pass of camera rays: shuffled 14.5 ms, rows 8.4, blocks 7.3 (blocks −4.5% over the scenes, the same bits) | a group's 64 threads should trace neighbours |
| Speed | A path for every pixel, not a fixed pool | "The pool of paths" has the table: 147 MB of paths at 1,280×720, 224 MB at 3,840×2,160; the pool takes 0% to 10% less time but in Sponza (2% longer) | memory that grows with the image |
| Speed | A list of commands for each pass; a read-back for each list | 1.5% to 5% longer; 2% to 3% longer than one read-back for four lists | the GPU has no work for most of a millisecond |
| Speed | More than one segment a dispatch | +15% (two) to +40% (four) | not explained; one segment stays |
| Speed | A ray's walk cut into passes of 8 to 64 nodes, its state kept in the path (so threads stop waiting) | +31% to +130% | the path grows from 64 to 160 bytes and is read and written more often; the path at 128 bytes alone costs 13% |
| Speed | One loop for the scene's tree and the meshes' trees | +8% | more state in the loop |
| Speed | One loop for both trees in which a thread whose ray is done takes its group's next ray (64 to 4,096 rays a group; the next ray taken at every node or at every 4th to 16th) | the same bits; Sponza with its maps and the glass balls: the loop alone +46% and +32%; 256 rays a group +45% and +27%; 1,024 rays +69% to +121% and +51% to +84% (the textured panels +23%, the open room +52%); 4,096 rays +149% and +152% | what the loop carries to take a ray costs more than the waiting it ends |
| Speed | The eye's kernels along a line of the slots with work in every step, not only in steps of one sample ("The pool of paths") | the same bits; a sample, with the line against without, reached two at a time: Sponza with its maps −11%, the glass balls −19%, the open room −17%, the shiny balls −3%, the textured panels +2%; four at a time: −5%, −10%, −8%, +2%, +4%; eight at a time: −1%, −4%, −2%, +6%, +9% | in a step of many samples nearly every slot has work, and a slot's neighbours in the line are not those of its block. For two to four samples it would pay in three scenes of five; then a later step of many more samples is given too many passes, reckoned from the short step's, whose cheap passes also let more into a batch (the bench's 32 samples after 2: 481 passes for 280 with work, the open room +4%) |
| Speed | That line in any step, while it is shorter than a half, three quarters or fifteen sixteenths of the pool | the same bits; reached four at a time as the line in every step (Sponza with its maps 19.6 to 20.7 ms a sample, the glass balls 16.6 to 18.6; without 21.0 and 19.0); in the bench's step of 32 samples after 2 the scenes without the light's kernel +2% to +16%, not told apart from the too many passes of the row above | not kept before the passes of a step are reckoned better |
| Speed | The line's slots written group by group between barriers (`workgroupBarrier`), or kept in what the kernels leave for each other (112 bytes a path, not 96) | barriers: +5% to +17% in a step that does not read the line; in the 112 bytes: +6% to +33% in the scenes without the light's kernel | a barrier in the kernel costs the walk; a word written into wide records costs more than one into an array of words (within 1% to 2%) |
| Speed | The third kernel's line of paths as an array of words too, not a field of the 96 bytes | the textured panels −1% to −2%, the glass balls +2% to +3%, the others within 2% | nothing gained |
| Speed | The light's paths that go on after their first rough surface carried to a second kernel, packed into a line (64 bytes a path) | the light's kernel 14.9, 22.9, 17.0, 24.3 and 13.4 ms a sample against 11.5, 21.0, 18.3, 22.8 and 12.6 (a sample +11%, +6%, −4%, +4%, +2%); with one bounce a run from one list to another: 19.1 to 33.9 ms (a sample +18% to +43%). Cut at the first rough surface (timing only) the kernel takes 4.3 to 13.5 ms | the paths that go on are few and differ from thread to thread; carrying them costs more than their packed groups save |
| Speed | No wait for the GPU between the light's kernel's dispatches | 26.47 against 26.52 ms a sample | nothing gained |
| Speed | Leaves of four triangles | leaves of two: −7% over the scenes, −13% on Sponza | more triangle tests than the few nodes saved |
| Speed | Leaves of up to four by a cost of a step in the tree builder | as leaves of two | nothing gained |
| Speed | 32 bins in the tree builder | −1% | twice the time to build |
| Speed | A node with both children's boxes (64 bytes) | +1%, same bits | the time is not in the reads |
| Speed | A tree of four children a node, not compressed | +3% (Sponza with maps −10%, glass and dark rooms +11% to +21%) | sorting four costs more than it saves |
| Speed | A stack of 64 | as now | nothing gained |
| Speed | One instance in each leaf of the scene's tree | 0% | the scenes have few instances |
| Speed | The walk for a way to a light enters the child with the larger box first, not the nearer | +0.7%, same bits but where two children are as near | nothing gained |
| Speed | Shadow rays traced at one place inside the surface's code | 0% (scenes ±15%: the coat balls −14%, plain Sponza +17%) | compiler's choices only |
| Speed | The stacks as module variables | −2% (two scenes −10% to −14%) | compiler's choices only: no less work |
| Speed | A tree builder that cuts the list only (no spatial splits) | with the cuts, Sponza: nodes visited by a ray after the first bounce 71.8 → 46.2, the three Sponza renders −11% to −21% | long triangles among small ones make the boxes overlap |
| Speed | Cuts in the tree without a margin (a cut now must cost under 0.95 of the list's best cut) | the open room took 8% longer (nodes visited 4.0 → 4.4 a bounce ray) | cuts that win by a hair make more nodes than the cost counts |
| Speed | Cuts tried across all three axes, wherever the list's sides overlap | the build took 5 to 13 s for 4 points more | the build time |
| Speed | A shared index helper in the tree builder's loops | Sponza's tree: 2.0 s with it, 0.43 to 0.59 s without (before the cuts) | build time only |
| Speed | Each object an instance with its own tree, as the default | Sponza: time × relMSE 2.68 against 0.96 as one mesh under one tree; a sample 96 ms against 33 ms | a tree over 103 overlapping objects; a scene that is to move keeps its instances (`extractScene(…, { instances: true })`) |
| Speed | Sky directions picked by the sky's whole brightness, not only where it is brighter than its mean | Sponza under a white picture: 109.5 ms against 70.8 ms with 8% more noise a pixel (time × variance −25% for the part above the mean); the sky balls: 6% less time, 9% less noise (−22%); the image means stay (0.04113 both; 1.0776 against 1.0775) | the directions a surface scatters into find the even part of a sky |
| Speed | Möller–Trumbore's triangle test | 3.5% faster; let 30,414 of 262,144 rays aimed at shared edges and corners through (11.6%) | light gets through between two triangles |
| Speed | The edge's corners put in one order for every ray, not only within a millionth of an edge | +7%, not +3.5% | the plain difference is right about the side by a wide margin otherwise |
| Speed | No such ordering at all | +2.4%; 15 of the 262,144 got through | the compiler joins a product and the difference into one step in one triangle and not in the other |
| Speed | The side test written as integers (`side != 0 && (det > 0) != (side == 1)`) | cost 8% to 13%, wherever the side was read from | `det × side < 0` is one multiplication and a comparison |
| Speed | A feature behind a test of the material at run time, not an override constant (stand-ins of about 60 lines of WGSL, five texture reads; 1280×720, 8 bounces, median of 5) | Cornell box +2.5%, Sponza +1.6% in Chromium, +3.2% and −0.4% in WebKit; behind an override constant that is 0: +0.3%, −0.4%, 0.0%, −0.4% | code that never runs costs up to 3%; an override constant takes all of it back |
| Speed | The surface's shading (its layers, frame and normals) handed to the BSDF by value, as one struct | +6.3% over four scenes (Sponza +3.3%, `caustic_small` +6.4%, `lamp_balls` +7.6%, `sky_balls` +8.1%); by pointer the same code is 2.2% faster over the sixteen scenes than the text it replaced | the struct is copied at each call: the BSDF is asked several times a surface (the light picked, the lights without a size, the direction onward) |
| Error of a sample | Independent random numbers (by hashing), not the Sobol' sequence | −8% time; time × relMSE 1.65 against 0.84 (Cornell box) and 2.09 against 0.96 (Sponza) | Sobol' roughly halves the error |
| Error of a sample | Roulette by the weight itself, not by its square root | the square root: 15% more time, less than half the error on Sponza (time × relMSE 5.71 → 2.71) | too many paths end early |
| Error of a sample | No roulette (every path to the last bounce) | time × relMSE 1.47 against 0.84 (Cornell box) and 2.77 against 0.96 (Sponza) | time spent on paths that carry little; better on the three held-out scenes, so where it starts is an option (`rrStart`) |
| Error of a sample | Surfaces that lose light (a single reflection between microfacets without the table; a path ended where the shading normal faced away) | the metal balls 5.5% from TGP's long render, 0.24% with the light kept; a third of the light was lost on the roughest metal, and glTF's layer formula gained up to 11% at low angles | a real surface does not lose it |
| Error of a sample | The table of what is lost between microfacets summed over a 48×48 grid of directions | entries 0.4% to 0.6% too high around a roughness of 0.3; the same number of directions spread by the golden ratio gives 0.02%; the metal balls were −0.5% from TGP with it, −0.24% without | the grid's error |
| Error of a sample | Point, spot and directional lights put among the emitting triangles and picked by power alone | the lamp balls 8 times noisier than TGP (relMSE 1.58 against 0.21) | the spot light gives 7% of the three lights' power and most of the light inside its cone; TGP weighs its lights at the point |
| Cache of light | Cells that also learn at the first surface and are read after any count of bounces | the open room at 8 bounces: the mean 0.46% high, blocks at the corners up to 6.6% (at 16 bounces every block within 0.8%). It gave more where paths are long: time × relMSE in the dark rooms −71%, with the small lamp −75% (the form kept: −57% and −51%) | the cells held light the limit of bounces cuts: the image differed wherever the limit shows |
| Cache of light | Cells on coated surfaces | the coat balls up to 12% off in the blocks between the balls | the light that leaves a coated surface is not the same in every direction, and a cell holds one mean |
| Cache of light | Every sample ends in a cell and every sample feeds the cells | the dark rooms: time × relMSE −91%; a mean 3.5% high in the open room at 8 bounces, growing with the samples | a cell's error is passed on to other cells (how much of the 3.5% was light the limit of bounces cuts, 3.7% there, was not measured) |
| Cache of light | The cells take in every 8 passes | a little faster | the image changed with how the work was cut up and with the samples reached at a time |
| Caustics | The light's paths sent every way, not aimed at the links | aimed at a ball around the links: the same floor error with a sixteenth of the paths | needs sixteen times the paths |
| Caustics | One ball around all links, not up to 8 around groups of them | with 8: the small lamp 0.00056 → 0.00015, a point light 0.0011 → 0.00029; `caustic_small` +13% a sample | more error for the same paths |
| Caustics | The grid a round's light paths are aimed by placed anew each round (a shift and a place in the cell of each round's own) | the sun through cut glass and through water, region relMSE at 16 to 256 samples, two seeds: +5% to +15% and +1% to +5%; with the place in a cell moved along one sequence round by round: 0% to +2% and 0% to +1%; the same time | more noise under lights without a size, where the rounds have to fill the places between them |
| Speed | The surface passed to the BSDF's 23 functions by pointer, not by value | the bench, two rounds in turn with the same kernels by value: the same bits and the same times (−1% to +1% where no other work disturbed a run) | no gain: the compiler does not copy the surface either way; the pointers need WGSL's `unrestricted_pointer_parameters` |
| Speed | A hit held against its triangle's plane (`ON_PLANE`) whatever its distance, not only a near one | +5.5% over four scenes (the open room +6.8%, `glass_balls` +7.5%) against +2.4% | the time; past 1024 times the distance a ray needs the test once in a thousand million |
| Speed | Two faces at one place (`SAME_PLACE`) told by limits kept as the walk goes, not by a comparison with the hit kept | +15% over the 16 scenes (Sponza +22%) against +2.5% | the time: the compiler's choices only, no less work |
| Caustics | Independent random numbers for the light's paths | Sobol': the small lamp at 16 samples 0.00064 → 0.00060 for +2% | more noise |
| Caustics | A path shared between the two kernels by the density with which the eye's path left the first surface it saw (all of it to the light's kernel on a rough surface, none in a mirror) | the power heuristic of both densities: no less noise, the light's kernel 10% faster, a glossy floor 0.00040 → 0.00057 | the power heuristic holds for lights without a size too, and the light's kernel then joins the eye at rough surfaces only |
| Caustics | A pane stops shadow rays and the kernel's joins | a sunlit room through a window: region mean 0.88 of the reference and relMSE 1040 (let through: 0.999 and 0.024); from inside, whole image 207 → 0.025; 10% faster with panes let through | nothing converged on a room seen through a window |
| Caustics | Dispersion by three indices, one each for r, g and b (a path carries one of the three after the first dispersive glass) | red − blue over blocks against three-gpu-pathtracer: cut glass 32.6% (one wavelength of 255 for a path: 3.75%); CompareDispersion 4.4, DragonDispersion 2.5, DispersionTest 2.7 (now 2.90, 2.23, 1.04) | fringes differ in colour from a sampled spectrum |
| Caustics | Dispersive glass is not a link | a prism under a small lamp, 16 samples: 15.9 (a link: 7.9); as a link that scene takes 20.2 ms a sample, not 12.2 | under a point light or the sun the rainbow was not there |
| Caustics | The sky's picture left to the eye's paths where it has a sun | `sky_balls` 1.43 (covered: 0.125; at 16 samples 6.13 against 0.18); covered costs +37% a sample and 221 MiB, not 178 | the eye's paths find a small sun by chance only |
| Caustics | Emitting surfaces above 0.25 sr covered by the light's kernel | a lamp of 0.69 sr (the glass balls) gained nothing for 27% more time; `glass_balls` as good at 16 samples and a third slower for the same error at 64 (the means hold: 1.0000 at 1,024 samples with the limit at 1 sr). One of 0.16 sr (the 1.5 m lamp) is 7 times better on the floor for 6% to 8% | weighing a lamp the path's own ray hits costs the path kernel 13% to 16% in scenes with much glass, and the eye finds a large lamp |
| Caustics | 1/16 path a pixel and sample and a radius that starts 2 pixels wide (now 1/2 and 3 pixels) | the gathered light's error against itself at 4,096 samples, the sun over water: at 16 samples 0.158 → 0.025, at 64 0.048 → 0.0095; time to an error of 0.016: 5.9 s → 0.9 s. A sample costs more: `caustic_water` 24.4 → 46.2 ms (+89%), `caustic_small` +163%, `caustic_sun` +199%, `lamp_balls` +143%, `sky_balls` +185% | mottle at 16 samples |
| Caustics | 1/4 path and a start of 4 pixels | the same error at 16 and 64 samples for 23% less time (35.9 ms on water) | draws focused caustics 1.6 times as wide |
| Caustics | 1 path or 1/4 a pixel and sample, not 1/16, before the photons (small lamp, 16 samples: floor relMSE, ms) | 1: 0.0004, 770; 1/4: 0.0008, 451; 1/16: 0.0022, 321 to 368 | cleaner on that floor for its time, but the rest of the picture pays for it |
| Caustics | Photons gathered only at the first rough surface a path saw through links | gathered at every one, 16 / 64 / 256 samples: water under a lamp 13.6 / 4.02 / 1.09 → 0.083 / 0.080 / 0.080, under a point light 10.3 / 106 / 961 → 0.167 / 0.163 / 0.162, over rough metal 17.7 / 3.28 / 0.93 → 0.047 / 0.036 / 0.033, the sky's picture through glass 0.287 / 0.042 / 0.011 → 0.168 / 0.030 / 0.0068; `caustic_water` +8.8% a sample | what the eye's own paths found from the later surfaces was rare and very bright: the whole error of the water scenes |
| Caustics | A photon grid of an eighth of the slots, or of half | with 1.77 million, against 4,096 samples of the same code, 16 / 64 / 256 samples: `caustic_water_close` relMSE 0.060 / 0.023 / 0.0091 → 0.030 / 0.012 / 0.0051, blocks of 16 pixels (rms) 7.1% / 3.6% / 1.9% → 3.9% / 2.0% / 1.2%; `caustic_water` blocks 1.22% / 0.60% / 0.30% → 0.89% / 0.44% / 0.23%; the same time, +25 MiB. Four times the slots, not eight: blocks 4.5% at 16 samples in the close view, +10 MiB | a close view threw most of its own photons away |
| Caustics | Four photons a slot | `caustic_water`, 16 / 64 samples: relMSE 0.0042 / 0.0013 → 0.0031 / 0.00087, blocks 1.73% / 0.86% → 1.23% / 0.60%; 60.1 ms a sample, not 50.1 (+20%), +10 MiB | 12% less time to an error: not taken |
| Caustics | Twice the radius | 0.0031 / 0.00085, blocks 1.83% / 0.98% (as it was: 0.0042 / 0.0013, 1.73% / 0.86%) | a focused caustic twice as wide |
| Caustics | Half the radius | 0.0097 / 0.0034 (as it was: 0.0042 / 0.0013) | more noise |
| Caustics | The photons of four samples at once | 0.0057 / 0.0017 (as it was: 0.0042 / 0.0013) | more noise |
| Caustics | Several wavelengths a path | at a smooth interface (GGX α 0.001) a second wavelength 64 rows of the table away keeps 0.00018 to 0.000011 of the lobe (α 0.01: 0.33 to 0.06; α 0.03: 0.85 to 0.56) | smooth dispersive glass gains nothing |
| Caustics | The light's kernel aimed by a table of the directions whose photons were gathered (three quarters of the paths, 256 directions a ball of links) | `caustic_water_close` relMSE −28% (−33% with the larger grid), its blocks the same, `caustic_close` the same | +13% to +15% a sample in every scene with caustics |
| Caustics | A path gathers only photons of its own wavelength (one in 255) | with the span of near wavelengths, 16 / 64 / 256 samples: `caustic_prism_sky` 0.471 / 0.139 / 0.050 → 0.081 / 0.034 / 0.023; `caustic_prism_sun_wide` 0.0138 / 0.0045 / 0.0015 → 0.0038 / 0.0020 / 0.0009; the same time and memory | too few photons a path can use |
| Caustics | Fog turns the light's kernel off | in fog, kernel off → on, 16 / 64 / 256 samples: a 10 cm lamp 0.873 / 0.268 / 0.072 → 0.276 / 0.064 / 0.020; a point light 25 / 1.6 / 2.1 → 0.132 / 0.035 / 0.0093 | a point light's caustics in fog were not there |
| Caustics | The sun as a direction without a size | with the disc, scenes with a directional light take +1.0% to +4.7% a sample (Sponza +1.0%, `caustic_sun` +2.7%, `lamp_balls` +4.7%) | the eye's glints of the sun were not finite, and its caustics had hard edges |
| Caustics | A glint drawn wider: a path that reaches a small lamp or the sun's disc through links alone counts as a beam as wide as its pixel's paths lie apart, and as much dimmer, narrowing with every sample (carried in the path's share) | 256 samples, two seeds, relMSE on the whole image: `caustic_prism_sun` 0.531 and 0.0016 → 0.0018 and 0.0023, `caustic_fog_sun` 0.071 and 0.00072 → 0.00048 and 0.00044, but `caustic_sun` 8.3·10⁻⁵ and 1.2·10⁻⁴ → 0.0014 and 0.0025 (27 pixels over the reference by 1); +1.9% to +5.7% a sample | one bright pixel became 8 to 27 specks of 2 to 5 where the picture was clean (flat faces put a pixel's paths closer together than the estimate says); a slower narrowing (exponents 0.67, 0.5, 0.33) and a threshold on how rare the sample is (16 to 4,096) did not remove them. The cause on smooth surfaces was GGX's far facets at the least alpha, now left out. In fog it is the only thing that helped: kept there, for the paths the fog has scattered ("In fog a small lamp counts as a beam") |
| Caustics | The least alpha's facets left out beyond 30 alphas, not 10 | 256 samples: `caustic_prism_sun` 0.0016 → 0.00021 either way, but `caustic_prism_small` 0.0154 → 0.0148 (10 alphas: 0.0057), `caustic_prism_tiny` 0.0273 → 0.0271 (0.0190) | a 10 cm lamp at 3.5 m is 1.6° wide, so the facets between 10 and 30 alphas (0.57° to 1.7°) still send single paths to it |
| Caustics | Frosted glass (roughness 0.3) as a link: `CAUSTIC_ROUGHNESS` 0.25 → 0.35 | `preset_frosted_small` and `preset_frosted_sun` at 256 samples, relMSE on the whole image: 0.051 → 0.011 and 0.019 → 0.0049, but a sample takes 18.7 → 78.9 ms and 19.2 → 78.4 ms; without it in the same time (1,080 samples) 0.0125 and 0.0047, and on the floor around the glass 0.052 and 0.021 against 0.035 and 0.018 | the same error in the same time on the whole picture, 1.2 to 1.5 times less on the floor only |
| Caustics | The kernel's choice from 8 samples with it and the next 8 by the paths from the eye alone | `caustic_large` and `caustic_glossy_large` dropped the kernel, which leaves 1.8 and 1.5 times less error in the same time | blocks of the Sobol' sequence that follow each other are not independent: what the two kinds differ by read as light the eye's paths gain. The samples of the same numbers are taken twice |
| Caustics | The kernel's choice with a pixel weighed by the mean of all four halves, and a term for light the paths from the eye alone do not find (the product of what the two kinds differ by in each half), weighed at 256 samples | by the spread alone the kernel would go in `caustic_medium` and `caustic_large`, where it leaves 18 and 1.8 times less error in the same time; with the term the eight scenes under the 40 cm and 1.5 m lamps chose as they do now, and the held-out metal balls kept the kernel (spread 0.22, light not found 0.011) where the paths from the eye alone leave 0.41 of the error | the weight hides a bright sample in its own pixel, so the term carried the choice, and it counts light not yet found in 4 samples as never found. relMSE's weight against the image with the kernel counts a bright sample in a dark pixel in full, and the spread alone then tells |
| Caustics | The kernel's choice with a pixel weighed by its own image with the kernel (the rule of 2026-12-21), by the median of the four halves, by the lesser half, or with the brighter half capped | its own image and the median: the lit room 0.054 and 0.058 where a long render's weights give 0.51, so the kernel stayed where it leaves 1.13 times the error. The lesser half: the room right (0.48 to 0.51), `caustic_large` and `caustic_glossy_large` 0.28 and 0.29 where the long render gives 0.23 and 0.24. The cap: all eleven scenes right only for a cap of 1.5 to 2 times and 0.05 to 0.1 | a bright sample both kinds share hides in its own pixel; the pixels beside it do not have it. (Weighing by the pixels beside it was dropped once because one bright pixel moved the number 100 times: that was this sample, counted) |
| Caustics | The kernel's choice under the 10 cm lamp and the sun's disc | the paths from the eye alone found the light in 0 to 2 of the judged pixels in 8 samples | nothing to judge by; the kernel always stays below 0.01 sr |
| Materials, lights | Fresnel's own formula for the shiny layer (index 1.5), as Cycles has it, not Schlick's | the ring at each ball's rim on the shiny balls (up to +2.6% a block against Cycles) goes away | glTF is the reference for what a material means, and three.js and three-gpu-pathtracer read it the same way |
| Materials, lights | Thin-walled glass as one interface (1 − F), as glTF and three-gpu-pathtracer count it | against Cycles, % beyond noise, one interface → the slab of two: `pane_room` 1.81 → 0.05 (worst block −7.8% → −0.6%), `fog_pane` 1.40 → 0.32 (−6.3% → +1.8%), LightsPunctualLamp 5.89 → 2.49, CarConcept 5.26 → 1.75, CompareVolume 2.39 → 1.37, TransmissionThinwallTestGrid 2.26 → 0.68, CompareTransmission 1.58 → 0.00, CompareIor 1.28 → 0.00; the other way TransmissionRoughnessTest 1.73 → 2.30, SunglassesKhronos 13.23 → 13.78. A sunlit room through a window, region mean: from outside 0.990 → 0.999, from inside 1.041 → 1.000. Time the same (+0.2% over the bench) | the floor seen through a pane was 6% to 8% darker in Cycles |
| Materials, lights | TGP's rule for what reaches the surface under sheen (a fitted formula's value, the smaller of what it gives for the view direction and for the light's) | with it ours and TGP agree in every block within 1.1% (512 samples, 640×360, 40×40 blocks), so the lobe is the same in both | it loses light: the fit is up to 0.07 off the lobe's albedo (0.2 for a smooth sheen seen head-on); ours are 1% to 6% brighter |
| Materials, lights | The rectangle of light as a black surface that emits and that the camera sees | the open room's inside 4% darker than TGP's | the light hung under a pale ceiling and kept the ceiling's light from the room; the owner chose the light without a surface |
| Materials, lights | The second set of uvs not read (a texture that asks for it refused) | against Cycles, read: BoxInterleaved 6.80 → 0.07, MultiUVTest 2.79 → 0.08 (with vertex colours) | models use it for textures that are drawn |
| Measuring | A renderer without a seed: its short render held against its whole long render, the error scaled by (N + n) / (N − n) | TGP's relMSE on the sky balls read 0.046 where it is 0.19; held against the rest of the long render it rose from 0.0102 to 0.0247 on the dark rooms and from 0.0153 to 0.0215 on the metal balls, and stayed within 4% on the other four | a firefly in the 64 is in the long render too, at a sixteenth; the factor repairs the mean of the squared error and not its division by the reference |
| Measuring | Long references of caustics made with the light's kernel itself | `caustic_mirror`'s region carried +1.19% of a fault of the kernel at one-sided faces (region means at 1,024 samples against eye-only renders of 16,384: `caustic_mirror` 1.0120 → 0.9998, `caustic_sky` 0.9925 → 0.9998 with the fault put right) | a reference must not share what it is to show (README, "Long references") |
| Measuring | The larger OIDN weights (`rt_hdr_alb_nrm.tza`, 1.84 MB, 430–470 ms) | worse in every scene at 16 samples; on Sponza the image right of the bright opening comes out black (relMSE 0.059, 11% darker), on the renderer's device and on the device the library asks for itself alike | not looked into further: the small weights are the ones used |

## Not tried, and why

- **Paths sorted before the walk** (by where they are or how long their rays will be), so that a group's threads
  finish together: the waiting in the first kernel is still there ("Where the time goes"), and packing gets none of
  it back where every path has a ray. A sort costs a pass over the paths each segment, and an order that is not
  the blocks' costs by itself: along the line of slots with work, the shiny balls and the textured panels took 6%
  and 9% longer in steps of eight samples, where nearly every slot has work ("Tried and not kept").
- **Path guiding**: a stage of its own. It changes the error of a sample, not its time, so it needs a long
  reference and the error tables of this file, not the bench.
- A tree of light sources: no scene here needs it.
- **Samples only where the picture is not yet still**: it changes what "a sample" means in every table of this
  file, and after the denoiser little is left to win. The denoised error falls slowly with the samples
  ("Denoising": from 16 to 256 samples by 1.3 times in the open room, 1.5 on the glass balls, 2.8 in Sponza, not at
  all on the sky balls), so samples moved from still parts to the others, at the same time, can leave at most what
  a render of about four times the samples leaves: 15% to 45% less error, near the long references' own noise.
- Bending the shading normal (Cycles, TGP) and microfacet-based normal mapping (Schüssler 2017): not built, so
  their speed is not measured.
- A table of what is lost between facets for two α (anisotropy): it would have four axes.
- **Glass that scatters inside, under a small light** ("The editor's frosted glass and jade"): what would find the
  lamp from inside is a connection that bends at the rough boundary (a search for the facet that sends a point
  inside to the lamp), or light's paths that enter the glass and are joined to the eye's inside it. Each is a stage
  of its own. Letting light through the boundary as if it were rougher than it reflects would cut the noise as the
  roughness does there, and changes what is seen through a thin part (the slab shows the wall behind it), which
  "What an image may change" does not allow.
- **Other GPUs**: every number here is of one Apple GPU. The same bits in every group size make that choice safe
  anywhere; whether another group size wins elsewhere is not known.
