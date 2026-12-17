# Scoreboard

Ours against three-gpu-pathtracer 0.0.31 (TGP) and MuTracer 0.4.0 (MU), written from `out/measure.json`
(`measure.ts`).

- Measured 2026-12-13 and 14 on an M2 Max, Chromium 159.0.8154.6 (headless, Metal), WebKit 27.2 (Playwright)
- Code: the commit that holds this file
- MuTracer is no longer measured: its numbers here are from 2026-12-13 (commit ad7ccace) and stay as they were
- Stage: denoising (after 3b, twelfth part). Diffuse, emissive and rough-metal surfaces, the dielectric's shiny layer (with its
  index of refraction and a colour of its own), glass (solid and thin-walled), sheen and a clear coat, none of them
  losing light; textures for color, normal, roughness with metalness, and emission;
  alpha cutouts; surfaces with one side or two; triangle lights that emit one way or both, rectangles of light without a surface,
  point, spot and directional lights, and a sky that is one color or a picture (an equirectangular map, sampled by
  its brightness); scenes taken from three.js
- How long things are measured: TGP's long renders are made once for a scene and its settings and kept
  (`out/ref`); the scoreboard's long references are 1,024 samples at 1280×720; a check or a search for a cause uses
  512 samples or fewer at 640×360 and medians over blocks; a timing run takes only the samples it needs to time one.
  Where a renderer's short render is the start of its long one (TGP takes no seed), it is held against the rest
  of the long render (the section on the sky as a picture says why)

## Where ours stands

- Ahead: least time to a given error on the Cornell box and on Sponza (0.30 and 0.32 of TGP's), on the three
  held-out scenes and on the scenes with stage 3b's materials; the seed is an argument; runs on the default limits with 6 storage buffers (7 where the light's kernel works) and no optional
  feature; no dependency; no bias switched on by default; within 0.03% of Mitsuba on the seven scenes that have a
  reference (drawn as Mitsuba draws surfaces); a white furnace of every kind of surface, glass among them, within
  0.02% of the sky; within 0.3% a block of Blender's Cycles on diffuse and metal surfaces, lights, textures and
  BLEND (the section on Cycles has where the two differ, and why); checkpoint and resume give the same bits; least GPU memory.
- Level: on balls of every kind under a picture of the sky with a small sun, and under a point, a spot and a
  directional light, time × relMSE is near TGP's (378 against 397, and 479 against 470 to 558). Sponza is ready in 0.6 to 0.7 s (taking it from three.js and preparing it), as TGP's is. MU's is ready in
  0.13 s.
- Drawn, none refused: all 157 of Khronos' glTF sample models (the section on extensions has how each stands
  against Cycles, and what is not drawn: points and lines, retroreflection).
- Not known: how it runs on a phone. No real device has drawn it; WebKit on the Mac is the check.

## Time × relMSE (lower is better): the number the experiments lower

Seconds × relMSE × 1,000 for one render, times as medians of 3 (`measure.ts efficiency`). Cornell box: 256×256, 32
bounces, 1,024 samples, against Mitsuba. Sponza: 1280×720, 8 bounces, 64 samples, ours against TGP's 1,024 samples and
TGP against ours. Ours with Russian roulette from the second bounce, as TGP has it.

| | Cornell box | Sponza |
|---|---|---|
| TGP | 2.61 (3.7 s, 0.00070) | 2.99 (6.0 s, 0.00050) |
| Ours at stage 3a (independent numbers, roulette by the weight) | 1.73 (2.0 s, 0.00086) | 8.45 (5.2 s, 0.00162) |
| + Sobol sequence, Owen-scrambled | 1.02 (2.1 s, 0.00048) | 5.71 (5.3 s, 0.00107) |
| + roulette by the square root of the weight | 0.85 (2.5 s, 0.00034) | 2.71 (6.2 s, 0.00044) |
| + the scene as one mesh under one tree | 0.85 (2.5 s, 0.00034) | 0.96 (2.2 s, 0.00044) |
| + no light lost at surfaces (**ours now**) | 0.84 (2.5 s, 0.00034) | 0.96 (2.2 s, 0.00044) |

The first and the last row are from the last run; the four between were measured as each change was made.
Ours now, with one thing switched back (the same run):

| | Cornell box | Sponza |
|---|---|---|
| independent random numbers | 1.65 | 2.09 |
| no roulette (every path to the last bounce) | 1.47 | 2.77 |
| each object an instance with its own tree | 0.84 | 2.68 |

- The Sobol sequence costs 2% of the time and roughly halves the error. The square root in the roulette keeps more
  paths: 15% more time, less than half the error on Sponza.
- One tree: the three.js scene is taken as one mesh in world space, each triangle naming its material, in place of a
  tree over 103 overlapping objects with a tree each. A sample of Sponza went from 96 ms to 33 ms. A scene that is
  to move keeps its instances (`extractScene(…, { instances: true })`) and the old speed.
- Kernel split: not done, because it has nothing to win here. Sponza has no shadow rays (the sky is its only
  light), a dispatch advances every path by one segment so all invocations do the same work, and a path that ends is
  replaced at once by the pixel's next sample, so no slot idles. The node layout: the two children of a node already
  sit side by side (one fetch of 64 bytes holds both boxes), so the layout itself had little to give; the tree over
  the instances was the cost.
- Scene preparation: the tree is built without a shared index helper in its loops. Sponza: 2.0 s at stage 3a, 0.43 to 0.59 s now,
  and 0.15 s to take it from three.js.

## Denoising

`measure.ts denoise`, 1280×720. Two steps after a render: the guides (`Renderer.guides`, an entry point of its own
in the shader, so a render that is not denoised runs none of it): for each pixel the colour and the normal of the
first surface that is not a mirror or clear glass, found through those, 16 rays a pixel; then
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
  samples). Where it has (the sky and lamp balls: light that reaches the floor through glass and off mirrors, as
  rare bright samples) the denoiser takes them for noise: 0.7% darker at 16 samples on the sky balls, 1.5% on the
  lamp balls, 3.2% at 1 sample. The denoised image is not one that loses no light; the render under it still is.
- **Caustics** become a faint smooth patch, and the sparkle around them goes (`out/show/denoise/lamp_balls_*`): the
  denoiser cannot give back what the samples did not find. That is the work of the next step.
- **Fine detail** (Sponza's textures; the brightness less its 5×5 mean, the part that goes with the long render's
  over the long render's own): 0.61 denoised at 16 samples, 0.66 at 64, 0.73 at 256, where the render itself has
  0.80, 0.85 and 0.86. The albedo guide keeps the textures' edges; the finest grain is smoothed, at every count.
- **The same bits**: the guides and the denoised image, made twice, in every row.
- **The larger weights** (`rt_hdr_alb_nrm.tza`, 1.84 MB, 430–470 ms) are worse here in every scene at 16 samples,
  and fail on Sponza: the image right of the bright opening comes out black (relMSE 0.059, 11% darker), on the
  renderer's device and on the device the library asks for itself alike, and it moves with the input scale. Not
  looked into further: the small weights are the ones used.
- MuTracer's own denoised output was not measured (its denoiser is not wired into the harness).

Pictures (noisy, denoised, the long render; and the guides): `out/show/denoise/`.

## Stage 4: speed

`bench.ts` (one page kept open; 1,280×720, 13 surfaces, 17 for glass and the dark rooms; median of 3 runs; M2 Max,
Chromium on Metal). ms a sample:

| Scene | Before | Before the cuts in the tree | Before the three kernels | Now (with the triangle test below, which costs 3.5%) | |
|---|---|---|---|---|---|
| Sponza with its maps (sky of one colour, a sun) | 39.7 | 33.4 | 27.7 | 20.0 | −50% |
| Sponza, plain surfaces | 75.3 | 60.9 | 54.2 | 27.3 | −64% |
| Sponza under a white picture of the sky | 132.5 | 70.8 | 55.6 | 27.4 | −79% |
| Glass balls | 31.8 | 28.7 | 28.3 | 16.8 | −47% |
| Caustics: a small lamp | 20.1 | 19.4 | 21.8 | 12.9 | −36% |
| Caustics: the sun | 17.5 | 16.6 | 16.5 | 12.4 | −29% |
| Lamp balls | 25.7 | 23.8 | 22.9 | 14.7 | −43% |
| Sky balls | 24.1 | 21.0 | 20.8 | 11.8 | −51% |
| Shiny balls | 15.1 | 13.9 | 13.6 | 9.11 | −40% |
| Coat balls | 20.2 | 18.8 | 18.5 | 10.2 | −50% |
| Open room |  | 15.7 | 15.8 | 10.7 |  |
| Panes that are partly there |  | 14.4 | 15.5 | 8.62 |  |
| Textured panels |  | 4.83 | 4.86 | 4.70 |  |
| Caustics: water over the floor |  | 29.3 | 28.9 | 16.9 |  |
| Dark rooms (held out) | 25.0 | 21.7 | 20.7 | 15.0 | −40% |
| Field of instances (held out) | 12.8 | 11.2 | 11.1 | 9.14 | −29% |

The error of a sample is what it was, but under a picture of the sky (below). The two held-out scenes are shown
and not in the mean a change is chosen by (they were in it for the first three changes below; each also won
without them). Against Cycles after the stage (the sky balls, the lamp balls, the glass balls, the open room, the
panes, the dark rooms, the field of instances, Sponza with its maps and with diffuse surfaces; again with the
three kernels): the numbers of the table in "Against Blender's Cycles" to 0.01 point. `measure.ts caustics`: the errors of its table
as they were (its times are from before the stage), the mirror's patch 2.0003. `measure.ts materials`: ours against three-gpu-pathtracer's long renders as in its
table (means and relMSE to the digits shown), the row of ours there is of the state before the triangle test
(its times are 3.5% longer now).

What was kept, each with the same bits run to run (`measure.ts determinism`: all true):

- **Leaves of two triangles, not four** (−7% over the scenes, −13% on Sponza): fewer triangle tests, a few more
  nodes. The triangles' order is scene data, so some images changed in their last bits.
- **Paths kept block by block of 8×8 pixels** (−4.5%, the same bits): a group's 64 threads trace neighbours.
  Camera rays of one block take about the same number of nodes, so the threads wait less for each other (pixels
  shuffled: 14.5 ms a pass of camera rays; rows: 8.4; blocks: 7.3). The two sizes are constants in one place
  (`BLOCK`, `GROUP` in `gpu/wgsl/storage.ts`).
- **Sky directions picked only where the sky is brighter than its mean** (Karlík et al. 2019). The directions a
  surface scatters into find the even part of a sky; an even sky is not picked from at all and costs no shadow
  ray. Sponza under a white picture: 109.5 → 70.8 ms with 8% more noise a pixel (time × variance −25%); the sky
  balls: 6% less time, 9% less noise (−22%). The image means stay (0.04113 both; 1.0776 against 1.0775).

- **The tree's builder may cut the space, not only the list** ("spatial splits", Stich et al. 2009): a long
  triangle among small ones is held by leaves on both sides of a plane, each with the box of its part, so its
  neighbours' boxes no longer overlap. Sponza: nodes visited by a ray after
  the first bounce 71.8 → 46.2; the three Sponza renders −11% to −21%. The other scenes have little to cut:
  the nodes they visit stay.
  - A leaf names its one or two items in the node itself (no table between, no triangle stored twice), so a
    triangle keeps its number: materials, lights and the triangle a ray starts on are as before.
  - A cut must cost under 0.95 of the list's best cut (`CUT_WORTH` in `bvh.ts`). Without that margin the open
    room took 8% longer (nodes visited 4.0 → 4.4 a bounce ray): cuts that win by a hair make more nodes than the
    cost counts.
  - What it costs: Sponza is ready after 1.8 to 2.1 s, not 0.8 to 1.4 s (the tree is made once for a mesh), and
    its tree has more nodes (with every cut taken, its 262,267 triangles were held 336,466 times). Cuts are tried across a node's longest side only and where the list's
    sides overlap by more than 0.1% of the root's area; with all three axes and no such limit the build took 5 to
    13 s for 4 points more.
  - No switch for a quicker build: the tree is made once for a mesh, and the app is to make it in a worker.
  - The same steps, more time, in two scenes: the small-lamp caustics +12% and the panes +8% visit the same nodes
    as before (counted) and take longer: the compiler's choices again (the leaf's loop was written three ways;
    each moves other scenes by as much).

- **A segment's work as three kernels** (−27% over the scenes against one kernel that did the whole segment). The
  walk through the trees for the paths' rays, the surfaces, the walk for the ways to a light: each a kernel over
  the paths (`trace`, `shade`, `shadow` in `gpu/wgsl/kernels.ts`), 96 bytes a path between them.
  - Small kernels: the walk's loop has few values to keep alive around it.
  - The third kernel works only on the paths that have a way to follow, packed into a line: its groups of
    threads are full of work or have none (8% less time than with all paths in it; that walk is a fifth to a third of the time where
    the scene has lamps to look for). The order in the line is not the same run to run; a path's result does
    not depend on it.
  - The one kernel is gone, and with it the trial that timed the two forms and kept the faster for a scene.
    Measured before it went (the sixteen scenes, 1,280×720): the one kernel was slower in fourteen (+7% to +84%,
    +33% over the scenes) and level in two (the textured panels +1%, the field of instances +4%); the trial
    chose the three in every scene and took 0% to 23% of a short render (the textured panels: 5.75 ms a sample,
    4.52 without it). Under a picture of the sky the two forms differed in the last bit of 1 to 7 pixels of
    65,536, and the trial chose by time, so two runs could differ: with one form they cannot.
  - What it costs: 96 bytes more a path beside the path's own 64 (50 MB and 34 MB for the pool's 524,288 paths,
    whatever the image's size: "The pool of paths" below). The wait for a render's first two samples in a new
    page is what it was with the trial (the textured panels 67 ms, the glass balls 110 ms, the sky balls 350 ms).
  - The size of a group of threads is as invisible in the image (16, 64 and 256 give the same bits). 16 takes
    45% longer than 64 here and 256 takes 5% longer, so 64 stays; a choice by timing would need the kernels
    compiled once for each size and is not built.

- **The hot loops have a constant bound** (the walks through the trees, the searches in the lights' tables): the
  same bits and the same time here. Chrome adds a counter of its own to a loop it cannot prove finite, and that
  was reported to cost a kernel like ours a factor of three on Direct3D with an NVIDIA GPU (pmndrs' WebGPU path
  tracer, 2026); not measured by us.

- **A triangle test that lets no ray through between two triangles** (+3.5% time; taken for what it keeps out,
  not for speed). Of 262,144 rays aimed at the edges and corners that the triangles of a bumpy sheet share
  (`measure.ts probe`, "edges"), the test before (Möller–Trumbore) let 30,414 through, 11.6%, on this GPU too:
  each triangle told the side of the shared edge from numbers of its own. Such rays are about one in ten million
  of a render's, which no table here shows; it would show as bright dots where a wall has much more light behind
  it than before it. Now none get through, here or on another GPU:
  - The corners are seen along the ray (Woop et al. 2013), and the side of an edge is told from its two corners
    alone, put in one order before anything is multiplied: the two triangles get the same number with the other
    sign, whatever the compiler does with the products.
  - That ordering is done only for a ray within a millionth of an edge (`NEAR_EDGE`); the plain difference is
    right about the side by a wide margin otherwise. With the ordering always: +7%. Without it: +2.4%, and 15 of
    the 262,144 got through (the compiler joins a product and the difference into one step in one triangle and
    not in the other).
  - The images change in their last bits (the distance and the place on the triangle are worked out another way).
    The rectangles of light keep their own test: a ray along a rectangle's diagonal can miss it, which loses one
    part in ten million of its light and lets nothing through.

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
  of a scene are of one run):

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

Where the time goes (the numbers behind what was tried):

- Time follows the nodes visited: about 5 G nodes a second on Sponza, 77 nodes a camera ray. Doubling the nearest
  hit's walk doubles the render. A shadow ray to a lamp costs about as many nodes as the ray before it: without
  those rays the ball scenes take half the time.
- It is not memory: nodes padded to 64 bytes cost 1% to 2.5%; a node that holds both children's boxes (one read a
  step, not two that depend on each other) +1%.
- **The threads of a group wait for each other**: a group runs as long as its longest ray. Nodes visited over the
  group's longest × 64: 0.90 for camera rays in Sponza, 0.56 and 0.48 for the first and second bounce; 0.80, 0.41
  and 0.16 on the glass balls. Leaving out every second thread saves 18%, every second group 50%. Up to half the
  time is waiting, on any GPU that runs threads in groups; nothing tried so far gets it back (below).
- The kernel without its shading code traces camera rays 23% faster (4.8 against 6.2 ms a sample on Sponza): the
  size of the kernel costs traversal speed on this GPU.
- One scene's time moves by 10% to 17% with changes that do no other work (Sponza under the white sky 70.8 → 61.2
  with the stacks declared elsewhere; the coat balls −14% and plain Sponza +17% with the shadow rays traced at
  one place in the code): the Metal compiler's choices, not ours. Each scene has its own kernel (the features it
  uses), so one scene's few percent say little; the bench's mean over fourteen is what a change is judged by.

Tried and not kept:

| What | Result | Why not |
|---|---|---|
| One loop for the scene's tree and the meshes' trees | +8% | more state in the loop |
| Leaves of up to four by a cost of a step in the tree builder | as leaves of two | nothing gained |
| 32 bins in the tree builder | −1% | twice the time to build |
| A node with both children's boxes (64 bytes) | +1%, same bits | the time is not in the reads |
| A tree of four children a node, not compressed | +3% (Sponza with maps −10%, glass and dark rooms +11% to +21%) | sorting four costs more than it saves |
| A stack of 64 | as now | — |
| Shadow rays traced at one place inside the surface's code | 0% (scenes ±15%) | compiler's choices only (after that code, not inside it: kept, above) |
| The stacks as module variables | −2% (two scenes −10% to −14%) | compiler's choices only: no less work |
| One instance in each leaf of the scene's tree | 0% | the scenes have few instances |
| More than one segment a dispatch | +15% (two) to +40% (four) | not explained; one segment stays |
| A ray's walk cut into passes of 8 to 64 nodes, its state kept in the path (so threads stop waiting) | +31% to +130% | the path grows from 64 to 160 bytes and is read and written more often; the path at 128 bytes alone costs 13% |
| The walk for a way to a light enters the child with the larger box first, not the nearer (the larger put first by the builder) | +0.7%, same bits but where two children are as near | nothing gained |
| Random numbers by hashing, not Sobol' | −8% time | Sobol' has less error a sample: not the same picture quality |

Not tried, and why:

- **Paths sorted before the walk** (by where they are or how long their rays will be), so that a group's threads
  finish together: the waiting in the first kernel is still there (the numbers above), and packing gets none of
  it back, since every path has a ray. A sort costs a pass over the paths each segment.
- **Other GPUs**: every number here is of one Apple GPU. The same bits in every group size make that choice safe
  anywhere; whether another group size wins elsewhere is not known.
- **Path guiding**: a stage of its own. It changes the error of a sample, not its time, so it needs a long
  reference and the error tables of this file, not the bench.
- A tree of light sources, adaptive sampling: no scene here needs the first; the second changes what "a sample"
  means in every table of this file.

## Caustics

`measure.ts caustics`, 1280×720, at most 12 bounces. Light that leaves a lamp, meets a mirror or clear glass first
(a link: a metal or clear glass with a roughness under 0.25) and then reaches the eye is found from the lamp's side
too: a second kernel (`LIGHT` in the shader) sends paths from the lamps towards a ball around the links and joins
every surface after the first link to the eye. Each such path is shared between the two kernels by one number both
can work out, the density with which the path from the eye left the first surface it saw: the light's kernel takes
all of it on a rough surface, none in a mirror. So nothing is counted twice or lost. The kernel works where the
scene has a link and a light without a size (point, spot, the sun) or emitting surfaces that fill no more than
0.25 sr from the middle of the links; `caustics: false` leaves everything to the paths from the eye. One path
leaves the lamps for every 16 pixels and sample.

The error is against a long render (two of 2,048 samples with the kernel at one path a pixel, averaged). "Floor":
the floor seen directly around the ball's and the ring's caustics, the part this is for.

| Scene | Samples | ms off | ms on | Floor relMSE off | on | Floor, denoised: off | on | Whole image relMSE off | on |
|---|---|---|---|---|---|---|---|---|---|
| A glass ball and a metal ring, a 10 cm lamp | 4 | 86 | 90 | 25.4 | 0.0088 | 0.0023 | 0.00011 | 6.28 | 0.43 |
| | 16 | 296 | 321 | 1.59 | 0.0022 | 0.0024 | 0.00004 | 1.23 | 0.11 |
| | 64 | 1,132 | 1,227 | 1.02 | 0.00053 | 0.0018 | 0.00002 | 0.28 | 0.062 |
| | 256 | 4,445 | 4,834 | 0.24 | 0.00014 | 0.0017 | 0.00001 | 0.069 | 0.013 |
| The same, a 1.5 m lamp | 16 | 311 | 331 | 0.0196 | 0.0028 | 0.00023 | 0.00005 | 0.0051 | 0.0018 |
| | 256 | 4,575 | 4,951 | 0.00096 | 0.00017 | 0.00003 | 0.00001 | 0.0003 | 0.0001 |
| The same, a point light | 16 | 338 | 381 | no caustic | 0.0041 | 0.0034 | 0.00014 | 64 | 0.021 |
| | 256 | 5,132 | 5,830 | no caustic | 0.00025 | 0.0027 | 0.00003 | 6.5 | 2.8 |
| The same, a mirror on the wall | 16 | 294 | 314 | 7.44 | 0.0135 | 0.0045 | 0.00013 | 6.86 | 2.11 |
| | 256 | 4,517 | 4,819 | 0.69 | 0.00082 | 0.0028 | 0.00003 | 0.36 | 0.11 |

- **Time to a quality, the small lamp:** 4 samples with the kernel (90 ms) are 27 times nearer the long render on
  that floor than 256 without (4.4 s). three-gpu-pathtracer at 64 samples: 2.2 s, floor relMSE 1.31 (ours with the
  kernel at 64: 1.2 s, 0.00053).
- **A point light and the sun** throw no caustic at all without the kernel (no path from the eye can find a light
  without a size through glass): the floor is 2% too dark there, and stays so after denoising. With it the floor's
  mean is within 0.05% of the long render.
- **After denoising** the caustics stay: the floor's mean is within 0.2% of the long render at 16 samples (without
  the kernel 1.9% to 6.6% darker: the denoiser takes the bright dots away with their light).
- **No light lost or gained:** the whole image's mean is within 0.1% of the long render's at 16 samples and more on
  the four scenes above; a long render with the kernel against one without, small and large lamp: 1.0002 and 0.9999.
  A point light against a 2 cm ball that sends the same light: 0.7% apart (the ball's triangles are that much less
  than a ball). The sun in an upright mirror at 45°: the patch on the floor is 2.0003 times the floor beside it
  (2 is right).
- **The same bits** twice, also with a small pool of paths and four samples at a time, in all nine scenes: the kernel's sums
  are whole numbers (1/1024 of a unit, rounded up or down by chance), 64 bits a colour, added atomically.
- **What it costs.** Nothing where it has nothing to do: without a link, or with only the sky or large lamps, the
  scene's shader is the one it had (sky balls and glass balls: the same bits and times on and off). Where it works:
  5% to 14% more time on the ball-and-ring scenes, 10% to 12% on lamp balls, about 35% on cut glass in the sun, 26%
  on the water (many links, long paths from the lamp), and 32 bytes a pixel (28 MiB here). A seventh storage buffer
  in the kernel's stage, under the default 8.

| Other scenes | Samples | ms off | ms on | relMSE off | on | Denoised: off | on | Mean over long: off | on |
|---|---|---|---|---|---|---|---|---|---|
| Cut glass in the sun (a faceted ball and a twelve-sided glass on a table) | 16 | 205 | 273 | 7.5 | 7.0 | 0.0058 | 0.0011 | 0.968 | 0.989 |
| | 256 | 3,105 | 4,150 | 63 | 47 | 0.0052 | 0.0009 | 0.985 | 0.993 |
| Rippled water over the floor (all of it seen through the water) | 16 | 447 | 546 | 66 | 46 | 0.061 | 0.046 | 1.017 | 1.014 |
| | 256 | 6,458 | 8,144 | 3.9 | 2.7 | 0.088 | 0.083 | 1.002 | 1.000 |
| Lamp balls (a point, a spot and a directional light) | 16 | 356 | 396 | 1.17 | 0.70 | 0.0050 | 0.0052 | 0.998 | 1.000 |
| | 256 | 5,456 | 6,100 | 0.145 | 0.092 | 0.0048 | 0.0050 | 1.000 | 1.000 |
| Glass balls (a 3 m lamp: left to the paths from the eye) | 256 | 7,480 | 7,476 | 0.0023 | 0.0023 | 0.0006 | 0.0006 | 1.000 | 1.000 |
| Sky balls (the sky alone) | 256 | 5,800 | 5,805 | 0.057 | 0.057 | 0.0046 | 0.0046 | 1.000 | 1.000 |

- **Cut glass in the sun:** the bright patches under the glass are there with the kernel and not without (the
  mean without is 1.5% to 3% under the long render; three-gpu-pathtracer's is 3.2% under, it has none either). The
  whole-image errors are large both ways and say little: they are a few very bright dots where the sun is found
  through glass by chance, in the long render too.
- **Not helped: caustics seen through glass or water, or in a mirror.** A point on the floor under water cannot be
  joined to the eye in a straight line, so these stay with the paths from the eye: bright dots at low counts, gone
  after denoising with some of their light (the water: 14% dark at 16 samples denoised, either way). They need
  photons kept where they land, or a search for the bent path. The kernel's first half, a path from a lamp towards
  the links with what it carries, is what a photon pass would start from.
- **Known costs, not yet looked into further:** weighing a lamp the path's own ray hits costs the path kernel 13%
  to 16% in scenes with much glass when written the plain way (the compiler's doing: the same arithmetic on other
  bits of the same word costs nothing). It is paid only where emitting surfaces are covered, which is why large
  lamps are left out; skipping the shadow ray where the light's kernel has the whole share took the same cost out
  of the other weight.
- **Choices measured.** Paths aimed at the ball around the links against paths sent every way: the same floor
  error with a sixteenth of the paths. Paths a pixel and sample, small lamp, 16 samples (floor relMSE, ms): 1:
  0.0004, 770; 1/4: 0.0008, 451; 1/16: 0.0022, 321 to 368. 1/16 is the default: more is cleaner on that floor for
  its time, but the rest of the picture pays for it. A lamp of 0.69 sr (glass balls) gained nothing for 27% more
  time and is left out by the 0.25 sr rule; one of 0.16 sr (the 1.5 m lamp) is 7 times better on the floor for 6%
  to 8%.

Pictures (16 samples off, on, the long render; under them both denoised and 64 samples on; close-ups; beside
three-gpu-pathtracer): `out/show/caustics/`.

## Caustics, second round: groups of links, densities, panes, the spectrum, the sky

`measure.ts caustics2`, 1280×720; relMSE over the caustic's region against 2×2,048 samples, at 64 samples unless
said; time for a sample from `bench.ts`. Measured 2026-12-15 and 16. Pictures: `out/show/caustics2/<step>/`.

| Step | What | Where it shows | Cost |
|---|---|---|---|
| E | The light's kernel aims at up to 8 balls around groups of links, not one ball around all | small lamp 0.00056 → 0.00015; point light 0.0011 → 0.00029 | caustic_small +13% a sample |
| D | Sobol numbers for the light's paths | small lamp at 16 samples 0.00064 → 0.00060 | +2% |
| A | The two kernels share a path by the power heuristic of their densities (lights without a size too); the light's kernel joins the eye at rough surfaces only | no less noise here; the light's kernel 10% faster; a glossy floor 0.00040 → 0.00057 | caustic_small ends at +4.6%, caustic_sun +8.9%, lamp_balls +6.9% |
| B | A pane (thin smooth glass with nothing else on it) lets shadow rays and the kernel's joins through; paths cross it without a bounce | a sunlit room through a window: region mean 0.88 → 0.999 of the reference, relMSE 1040 → 0.024; from inside, whole image 207 → 0.025 | none without panes; 10% faster with |
| S | Dispersion: one wavelength of 255 for a path, weights never negative that average to white | cut glass against three-gpu-pathtracer, red − blue over blocks 32.6% → 3.75%; DispersionTest relMSE at 128 samples 0.42 → 0.13, CompareDispersion 0.40 → 0.53 | at most 127 bounces; time within 5% |
| N | Dispersive glass is a link | a prism under a small lamp, 16 samples: 15.9 → 7.9; under a point light or the sun the rainbow was not there | that scene 12.2 → 20.2 ms a sample at 16 |
| G | Where the sky's picture has a texel 100× its mean, the light's kernel sends light from the picture at the links | sky_balls 1.43 → 0.125 (16 samples: 6.13 → 0.18) | sky_balls +37% a sample, 178 → 221 MiB |

- Scenes without caustics keep their bits and times through every step (12 of the bench's 16; `caustic_small`,
  `caustic_sun`, `lamp_balls`, `caustic_water` and, with G, `sky_balls` change).
- The window seen from outside has a reference made with B itself (nothing before B converges on it); from inside,
  B agrees with the reference from before B within 0.13%.
- **Not done, and still wrong:**
  - Caustics seen through water or glass, or in a mirror: the next section.
  - Large lamps stay out above 0.25 sr: with them `glass_balls` is as good at 16 samples and a third slower for the
    same error at 64 (the means hold: 1.0000 at 1,024 samples with the limit at 1 sr).
  - Single bright pixels in `caustic_point` and `caustic_sun` (relMSE 188 at 1,024 samples): a caustic seen in a
    mirror or through glass, lit by a light without a size. Without those paths (1.2% of the sun scene's light) the
    relMSE is 0.0016. They are the same paths as the first item's.
  - The floor seen through a pane was 6% to 8% darker in Cycles: the section on thin-walled glass.
- **One-sided faces** (found after the round): the light's kernel tested from the lamp's side whether a face is
  there, so behind a one-sided face it counted light the eye's picture does not have. Now a ray that passed such a
  face from behind keeps its path with the eye, and ends a light path or its join. Against eye-only renders of
  16,384 samples, region means at 1,024 samples: `caustic_mirror` 1.0120 → 0.9998, `caustic_sky` 0.9925 → 0.9998.
  `caustic_small` +7.4% a sample. The long references of `caustics2` made with the light's kernel before this
  carry that error (`caustic_mirror`'s region +1.19%).

## Caustics seen through glass or water, or in a mirror: photons gathered

`measure.ts caustics2`, 1280×720, measured 2026-12-16. The paths no other part finds: from the camera through
links to a rough surface, and from there through links to a lamp the light's kernel covers. The light's kernel
leaves a photon at the first rough surface after links; an eye path that came through links gathers there, and
gives up its own way to those lamps through links, so nothing is counted twice (the parts add up to the eye-only
truth: `caustic_sky` 1.0001). One radius for the image, 2 pixels wide at the links at first, shrinking by Knaus and
Zwicker's sequence (α = 2/3) every 8 samples, so the limit is the exact image; within the radius light is blurred
(README, "What an image may change"). A grid of 1.77 million slots keeps one photon a slot, chosen evenly by a
seeded key, with the count of those that fell there: no light is lost and the bits are the same run to run.

Region relMSE before → after, and the region's mean against the truth after (eye-only at 16,384 samples; for
lights without a size a small disc or ball stands in, or the gather itself at 4,096 samples):

| Scene | 16 samples | 64 | 256 | Mean at 16 / 256 |
|---|---|---|---|---|
| Water over the floor, a lamp | 82.9 → 9.72 | 20.4 → 2.81 | 4.95 → 0.74 | 0.9944 / 1.0011 |
| Water, the sun | 11,000 → 0.26 | | 4,900 → 0.019 | 0.94 at 16 (the eye's glints on the water, there before too) |
| Water, a point light | 652 → 0.29 | | | |
| The caustic in the mirror | 6.08 → 0.84 | 1.40 → 0.23 | 0.35 → 0.069 | 0.996 / 1.003 |
| The sun, seen through the cut glass | 17.7 → 0.011 | | | 0.993 |
| The sun's caustic in a mirror | 60 → 0.0004 | | | 1.0004 |
| A point light, seen in the ring | 0.14 → 0.002 | | 22 → 0.003 | 1.006 / 0.9995 |
| The sky's picture, through glass | 1.07 → 0.36 | | 0.062 → 0.012 | 1.006 / 1.0005 |

- The gather's own shift of the mean (the eye's noise taken out with the same seeds) is at most 0.04%, whole image
  and region, at 16, 64 and 256 samples in every scene. The worst blocks at receivers' edges: water 0.68 to 0.72
  of the truth, the mirror 0.57 to 0.74, a point light 1.17.
- Cost: `caustic_water` +43% a sample, `caustic_small` and `caustic_sun` +18%, `lamp_balls` and `sky_balls` +11%
  (about 10% of it is running the frame in steps of 8 samples); about 25 MiB. Scenes without caustics keep
  their bits and times.
- The single bright pixels of the round before are gone (they were these paths).
- **More photons** (after the table above): the light's kernel sends 1/2 path a pixel and sample where it was
  1/16, and the radius starts 3 pixels wide. The gathered light's error against itself at 4,096 samples (water's
  region): the sun over water at 16 samples 0.158 → 0.025, at 64 0.048 → 0.0095; the mottle at 16 samples is gone.
  Time to a fixed error of the gathered light (the sun over water, 0.016): 5.9 s → 0.9 s. A sample costs more:
  `caustic_water` 24.4 → 46.2 ms (+89%), `caustic_small` +163%, `caustic_sun` +199%, `lamp_balls` +143%,
  `sky_balls` +185%. The other setting measured: 1/4 path and a start of 4 pixels has the same error at 16 and 64
  samples for 23% less time (35.9 ms on water), and draws focused caustics 1.6 times as wide.
- Two faults of the gather found by running it: it counted paths longer than the bounce limit (the prism's
  sparkling block: 1.93 → 0.97 of the truth); photons were made again inside a stretch when the render dropped
  the cache. `measure.ts determinism` now has a scene with the gather: the same bits run to run, resumed inside a
  stretch, and in steps (21 variants).
- Glossy surfaces under the gather (roughness 0.3, a clear coat, rough metal): region means 0.996 to 0.997 of the
  truth at 1,024 samples.
- The focused spot and the prism read low or high only against noisy truths: with 32,768 and 49,152 samples for
  the truth they are within 0.7% over ±10 pixels and 1.0005 over the region.
- Still there: the eye's glints on water under a light without a size (rare, very bright samples; before the
  gather too); beside the glass ball the light kernel's joined caustic is +2.5% over ±2 pixels (+0.6% over ±40).

## Caustics, fourth round: the sun's size, photons at every rough surface, a larger grid, fog

`measure.ts caustics2 --counts=16,64,256`, 1280×720, measured 2026-12-16. The numbers of every scene are in the
next section's table. Pictures: `out/show/caustics2/W_sheets/` (a sheet a scene: before above, after below; 16, 64
and 256 samples, then the reference).

- **The sun has a size.** A directional light's disc is 0.53° across (`extractScene`'s `sunAngle`; 0 for none).
  The eye's paths find the disc by direction, weighed against looking for it, and the light's kernel sends its
  paths from directions in the disc, so a caustic of the sun has soft edges and the eye's glints of it are finite.
  - Checked with a disc 0.1 rad wide, where the eye's paths converge (`…_wide`), region means against the eye alone
    at 256 samples: cut glass 0.9983, the sun's caustic in a mirror 1.0000, water 0.9978 (whole image 0.9991), the
    prism 1.0002.
  - Time: scenes with a directional light +1.0% to +4.7% a sample (Sponza +1.0%, `caustic_sun` +2.7%, `lamp_balls`
    +4.7%). The others keep their bits, but for `sky_balls` (+2.0%, by the compile alone).
  - Against Cycles with the same disc: the rows of lamp balls and Sponza in "Against Blender's Cycles".
- **Photons are gathered at every rough surface after the first one a path saw through links**, not at that one
  alone. What the eye's own paths found from the later ones (through links to a small lamp) was rare and very
  bright: it was the whole error of the water scenes, whatever the radius, the number of photons or the grid.
  - Region relMSE at 16 / 64 / 256 samples: water under a lamp 13.6 / 4.02 / 1.09 → 0.083 / 0.080 / 0.080 (the
    reference's own noise: 0.072), under a point light 10.3 / 106 / 961 → 0.167 / 0.163 / 0.162 (0.12; the mean
    1.07 → 1.006), over rough metal 17.7 / 3.28 / 0.93 → 0.047 / 0.036 / 0.033, the sky's picture through glass
    0.287 / 0.042 / 0.011 → 0.168 / 0.030 / 0.0068. Scenes seen directly are the same.
  - Time: `caustic_water` +8.8% a sample, the other scenes with caustics within 2%; scenes without keep their
    bits.
- **The photons' grid has 1.77 million slots** (589,824 cells), eight times as many: about four for each photon of
  a stretch. Cubes of different places share a slot by chance and one photon is kept, so a close view (small cubes,
  most photons outside the picture) threw most of its own away. Against a 4,096-sample render of the same code,
  16 / 64 / 256 samples:
  - `caustic_water_close`: relMSE 0.060 / 0.023 / 0.0091 → 0.030 / 0.012 / 0.0051; blocks of 16 pixels (rms)
    7.1% / 3.6% / 1.9% → 3.9% / 2.0% / 1.2%.
  - `caustic_water`: blocks 1.22% / 0.60% / 0.30% → 0.89% / 0.44% / 0.23%; `caustic_water_sun`: 1.01% / 0.51% /
    0.26% → 0.68% / 0.35% / 0.17%.
  - `caustic_close` (the glass ball's focused spot): the same; its error is not the gather's.
  - Time: the same (five scenes with caustics, two rounds each of 1, 4 and 8 times: within 1%). Memory: +25 MiB
    (237 → 262 MiB at the peak). Four times the slots: blocks 4.5% at 16 samples in the close view, +10 MiB.
- **The light's kernel works in fog.** Its paths scatter in the fog as the eye's do; a scattering after a link is
  joined to the eye (a shaft of light in the air) and the path goes on from it, and joins at surfaces are dimmed by
  the fog on the way to the eye. Before, fog turned the kernel off. A glass ball and a metal ring in fog (0.1 a
  metre), relMSE at 16 / 64 / 256 samples, kernel off in fog → on:
  - the sun 0.1 rad wide, against the eye alone: 0.140 / 0.034 / 0.0089 → 0.0149 / 0.0040 / 0.0011; mean 1.0000 /
    1.0000 / 1.0001;
  - a 10 cm lamp, against the eye alone: 0.873 / 0.268 / 0.072 → 0.276 / 0.064 / 0.020; mean 0.9988 / 0.9992 /
    1.0000;
  - a 1.5 m lamp, against the eye alone: 0.028 / 0.0069 / 0.0017 → 0.024 / 0.0068 / 0.0015; mean 1.0001 / 1.0001 /
    1.0002;
  - a point light, against the full renderer at 4,096 samples: 25 / 1.6 / 2.1 → 0.132 / 0.035 / 0.0093 (its
    caustics were not there);
  - the sun, the same: 4.3 / 1.7 / 0.69 → 0.0057 / 0.0026 / 0.071 (at 256 samples the eye's glints of the disc on
    the ball).
  - Time: as the kernel costs elsewhere, 16 → 60 to 67 ms a sample in these scenes, 170 → 260 MiB. Under the
    1.5 m lamp that is more time to the same error over the whole image, whose noise is the fog's own (on the floor
    beside the ball: 0.038 / 0.0092 / 0.0024 → 0.015 / 0.0040 / 0.0011). Scenes without fog, and fog without links,
    keep their bits.
- **Photons of near wavelengths.** Where the eye's path and the photon each carry one wavelength, the path gathers
  the photons within a span of its own: 8 rows of the table of 255 either way in the first stretch, shrinking with
  the radius (README, "What an image may change"). Before, only its own: one photon in 255. Region relMSE at 16 /
  64 / 256 samples:
  - `caustic_prism_sky` 0.471 / 0.139 / 0.050 → 0.081 / 0.034 / 0.023; region mean 1.0035 / 1.0003 / 1.0021 (before
    1.0037 / 1.0009 / 1.0024); the colour channels' means at 256 samples 1.0021, 1.0041, 1.0002 (before 1.0025,
    1.0051, 0.9999).
  - `caustic_prism_sun_wide` 0.0138 / 0.0045 / 0.0015 → 0.0038 / 0.0020 / 0.0009; mean 1.0002 at every count, each
    colour channel within 0.05%.
  - `caustic_prism_sun` (against the full renderer) 0.0114 / 0.0030 → 0.0029 / 0.0007 at 16 / 64.
  - `caustic_prism_small` the same (1.85 → 1.80 at 16 samples): its error is the eye's glints of the lamp.
  - Time and memory: the same. Bits change where dispersive glass is seen through links.
- **Measured and not taken** (the gathered light's error against itself at 4,096 samples, `caustic_water`, 16 / 64
  samples, before the larger grid: relMSE 0.0042 / 0.0013, blocks 1.73% / 0.86%, 50.1 ms a sample):
  - Four photons a slot: 0.0031 / 0.00087, blocks 1.23% / 0.60%, 60.1 ms (+20%), +10 MiB: 12% less time to an
    error.
  - Twice the radius: 0.0031 / 0.00085, blocks 1.83% / 0.98%; a focused caustic twice as wide. Half the radius:
    0.0097 / 0.0034. The photons of four samples at once: 0.0057 / 0.0017.
  - Several wavelengths a path: at a smooth interface (GGX α 0.001) a second wavelength 64 rows of the table away
    keeps 0.00018 to 0.000011 of the lobe (α 0.01: 0.33 to 0.06; α 0.03: 0.85 to 0.56), so smooth dispersive glass
    gains nothing.
  - Aiming the light's kernel by a table of the directions whose photons were gathered (three quarters of the
    paths, 256 directions a ball of links): `caustic_water_close` relMSE −28% (−33% with the larger grid), its
    blocks the same, `caustic_close` the same, +13% to +15% a sample in every scene with caustics.
- **Still wrong:**
  - The eye's glints of the sun's disc and of small lamps on glass and water: single bright pixels at 256 samples
    (`caustic_prism_sun` 0.53, `caustic_fog_sun` 0.071, `caustic_prism_small`).
  - In fog, under a light without a size, a shaft seen through glass or in a mirror is not drawn.
  - `caustic_water_sun_wide` reads 0.9978 over the water (whole image 0.9991) and `caustic_sun_wide` 0.9983 at
    every count.

## Caustics as they stand: every scene against a long reference

`measure.ts caustics2 --counts=16,64,256`, 1280×720, measured 2026-12-16 with the code of this commit. References
as the README's "Long references" says: the eye's paths alone where they converge (for the sun, with a disc 0.1 rad
wide: `…_wide`); for a light without a size a stand-in of the same power the eye converges on, named here; for the
sun's own disc and for fog under a light without a size, the full renderer at many samples, which shows noise and
not a wrong mean. "Floor" is the reference's own error from noise over the region. Region relMSE, before this
round → now where the reference is the same; means are whole image / region at 256 samples; time for a sample at
64.

| Scene | Reference (samples) | Floor | 16 samples | 64 | 256 | Means at 256 | ms a sample |
|---|---|---|---|---|---|---|---|
| `caustic_small` | eye, 16384 | 0.0031 | 0.0034 → 0.0034 | 0.0031 → 0.0031 | 0.0031 → 0.0031 | 1.0001 / 1.0005 | 46.5 |
| `caustic_point` | stand-in caustic_tiny, eye, 65536 | 0.0054 | 0.0067 → 0.0067 | 0.0062 → 0.0062 | 0.0061 → 0.0061 | 1.0062 / 1.0075 | 48.8 |
| `caustic_glossy_small` | eye, 16384 | 0.0029 | 0.0033 → 0.0033 | 0.0030 → 0.0030 | 0.0029 → 0.0029 | 1.0001 / 1.0007 | 46.4 |
| `caustic_large` | eye, 16384 | 1.2·10⁻⁵ | 4.0·10⁻⁴ → 4.3·10⁻⁴ | 1.0·10⁻⁴ → 1.1·10⁻⁴ | under 5·10⁻⁵ → 3.5·10⁻⁵ | 1.0000 / 1.0006 | 48.3 |
| `caustic_huge` | eye, 16384 | 1.2·10⁻⁶ | 0.0019 → 0.0019 | 4.0·10⁻⁴ → 3.7·10⁻⁴ | 1.0·10⁻⁴ → 8.4·10⁻⁵ | 1.0000 / 1.0001 | 11.6 |
| `caustic_mirror` | eye, 16384 | 0.0077 | 0.0091 → 0.0091 | 0.0080 → 0.0080 | 0.0077 → 0.0077 | 1.0006 / 1.0022 | 33.2 |
| `caustic_close` | eye, 16384 | 0.017 | 0.040 | 0.036 | 0.021 | 1.0074 / 1.0074 | 55.1 |
| `caustic_water` | eye, 16384 | 0.072 | 13.64 → 0.082 | 4.02 → 0.080 | 1.09 → 0.079 | 1.0003 / 1.0008 | 52.4 |
| `caustic_water_close` | eye, 16384 | 0.098 | 0.138 | 0.119 | 0.113 | 0.9976 / 0.9976 | 62.1 |
| `caustic_water_point` | stand-in caustic_water_tiny, eye, 65536 | 0.117 | 10.31 → 0.166 | 106 → 0.162 | 961 → 0.161 | 1.0064 / 1.0063 | 53.0 |
| `caustic_water_gloss` | eye, 16384 | 0.071 | 12.49 → 0.081 | 4.07 → 0.079 | 1.04 → 0.078 | 1.0004 / 1.0009 | 52.8 |
| `caustic_water_coat` | eye, 16384 | 0.072 | 13.55 → 0.094 | 4.10 → 0.084 | 1.04 → 0.081 | 1.0005 / 1.0009 | 59.9 |
| `caustic_water_metal` | eye, 16384 | 0.030 | 17.65 → 0.046 | 3.28 → 0.035 | 0.931 → 0.032 | 1.0001 / 0.9999 | 51.8 |
| `caustic_water_sun` | full, 16384 | 1.4·10⁻⁵ | 0.0044 | 0.0011 | 3.2·10⁻⁴ | 1.0000 / 1.0000 | 55.5 |
| `caustic_water_sun_wide` | eye, 32768 | 0.0043 | 0.0093 | 0.0057 | 0.0047 | 0.9991 / 0.9978 | 55.2 |
| `caustic_sun` | full, 16384 | 5.1·10⁻⁶ | 0.0030 | 7.1·10⁻⁴ | 1.8·10⁻⁴ | 0.9999 / 1.0000 | 49.9 |
| `caustic_sun_wide` | eye, 32768 | 0.0019 | 0.058 | 0.0075 | 0.0046 | 0.9983 / 0.9983 | 50.1 |
| `caustic_sun_mirror` | full, 16384 | 4.7·10⁻⁸ | 5.2·10⁻⁵ | 1.3·10⁻⁵ | 3.3·10⁻⁶ | 1.0000 / 1.0000 | 9.5 |
| `caustic_sun_mirror_wide` | eye, 65536 | 1.2·10⁻⁴ | 1.8·10⁻⁴ | 1.3·10⁻⁴ | 1.2·10⁻⁴ | 1.0000 / 1.0000 | 9.3 |
| `caustic_window` | eye, 16384 | 0.0016 | 0.087 → 0.087 | 0.022 → 0.023 | 0.0068 → 0.0069 | 1.0000 / 0.9996 | 26.2 |
| `caustic_window_inside` | eye, 16384 | 0.0011 | 0.0073 → 0.0075 | 0.0026 → 0.0027 | 0.0015 → 0.0015 | 0.9998 / 0.9996 | 40.0 |
| `caustic_sky` | eye, 32768 | 8.8·10⁻⁴ | 0.287 → 0.168 | 0.042 → 0.030 | 0.011 → 0.0068 | 1.0001 / 1.0003 | 49.5 |
| `caustic_prism_small` | eye, 32768 | 0.0075 | 2.49 → 1.80 | 1.36 → 0.940 | 0.234 → 0.177 | 1.0009 / 1.0048 | 52.0 |
| `caustic_prism_sky` | eye, 32768 | 0.0037 | 0.580 → 0.081 | 0.197 → 0.034 | 0.067 → 0.023 | 1.0003 / 1.0021 | 52.4 |
| `caustic_prism_sun` | full, 16384 | 2.1·10⁻⁵ | 0.0029 | 7.5·10⁻⁴ | 0.531 | 1.0009 / 1.0009 | 52.3 |
| `caustic_prism_sun_wide` | eye, 32768 | 1.8·10⁻⁴ | 0.0038 | 0.0020 | 9.3·10⁻⁴ | 1.0002 / 1.0002 | 52.2 |
| `sky_balls` | eye, 16384 | 0.0028 | 0.051 → 0.051 | 0.021 → 0.021 | 0.0081 → 0.0078 | 1.0000 / 0.9998 | 54.6 |
| `lamp_balls` | eye, 16384 | 8.5·10⁻⁴ | 0.594 → 0.592 | 0.102 → 0.102 | 0.077 → 0.076 | 1.0000 / 1.0000 | 44.2 |
| `glass_balls` | eye, 16384 | 7.4·10⁻⁵ | 0.081 → 0.081 | 0.020 → 0.020 | 0.0047 → 0.0047 | 1.0000 / 1.0000 | 16.5 |
| `caustic_fog_large` | eye, 16384 | 2.7·10⁻⁵ | 0.024 | 0.0068 | 0.0015 | 1.0002 / 1.0002 | 59.9 |
| `caustic_fog_small` | eye, 16384 | 8.6·10⁻⁴ | 0.276 | 0.064 | 0.020 | 1.0000 / 1.0000 | 59.5 |
| `caustic_fog_point` | full, 4096 | 5.3·10⁻⁴ | 0.132 | 0.035 | 0.0093 | 0.9996 / 0.9996 | 63.2 |
| `caustic_fog_sun` | full, 4096 | 6.3·10⁻⁵ | 0.0057 | 0.0026 | 0.071 | 0.9999 / 0.9999 | 67.3 |
| `caustic_fog_sun_wide` | eye, 16384 | 1.3·10⁻⁴ | 0.015 | 0.0040 | 0.0011 | 1.0001 / 1.0001 | 67.1 |

- Against a stand-in the means carry the stand-in's own offset (`caustic_point` +0.6% to +0.75%, the same before
  the work).
- The sections above keep their numbers as measured then; their references made with the light's kernel before
  one-sided faces were put right carry that error (`caustic_mirror`'s region +1.19%). This table replaces them.

## Thin-walled glass is a slab of two interfaces

A thin wall lets through (1 − F)/(1 + F) and reflects 2F/(1 + F), every bounce inside summed, as Cycles' thin
wall; tinted, rough and filmed thin glass follow Cycles' formulas too. glTF and three-gpu-pathtracer count one
interface (1 − F). It holds for the eye's paths, the light's kernel, panes and the shadow rays through them, and
the gather. A furnace of every surface: 1.000119.

| Against Cycles, % beyond noise | Before | After |
|---|---|---|
| `pane_room` (worst block −7.8% → −0.6%) | 1.81 | 0.05 |
| `fog_pane` (worst block −6.3% → +1.8%) | 1.40 | 0.32 |
| LightsPunctualLamp | 5.89 | 2.49 |
| CarConcept | 5.26 | 1.75 |
| CompareVolume | 2.39 | 1.37 |
| TransmissionThinwallTestGrid | 2.26 | 0.68 |
| CompareTransmission | 1.58 | 0.00 |
| CompareIor | 1.28 | 0.00 |
| TransmissionRoughnessTest (its sample of index 1.0 is thin for us, solid in Cycles) | 1.73 | 2.30 |
| SunglassesKhronos | 13.23 | 13.78 |

- Against three-gpu-pathtracer, which follows glTF, most models stay within 0.1% to 0.6% in the mean;
  LightsPunctualLamp goes from 1.012 to 0.916 of it.
- A sunlit room through a window, region mean against the eye-only reference: from outside 0.990 → 0.999, from
  inside 1.041 → 1.000 (the references before were made with one interface).
- Time: the same (+0.2% over the bench). Bits change in `glass_balls` (its thin ball) and, through the shader's
  compile alone, in `sky_balls` and `coat_balls` (code they never run changed; their times did not).

## Against Blender's Cycles

`measure.ts cycles` (Blender 5.3.0, Cycles on Metal; `cycles.py`). A third reference beside Mitsuba and
three-gpu-pathtracer, and the only one that reads the scenes from a glTF file with an importer of its own: three.js's
exporter writes the scenes built in the page, Sponza is a file already. 640×360, 1,024 samples, two seeds of each
renderer; Cycles with 12 bounces, ours with 13 surfaces (the same paths), nothing in Cycles that trades exactness
for speed (no adaptive sampling, clamping or blurring of glossy paths, a box filter, point and spot lights
without a size, the sun's disc 0.53° across in both). In
blocks of 40×40 pixels: the noise of a block's mean is taken from how far each renderer's two seeds are apart, and
"beyond noise" is what is left of the blocks' root-mean-square difference after it.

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
  one colour. Under a picture of the sky and under lights without a size the difference is the next point's.
- **Sponza** (the question this started from: the image means agree within 0.1%, one block 17% apart at 256
  samples). The image mean says little: most of it is the sky seen through the roof. The dark blocks at 256 samples
  have a noise of several percent, and under it two differences that are real and meant, with opposite signs:
  - Normal textures: where the texture's normal faces away from the ray, or sends the path under the true surface,
    Cycles ends the path. Ours mirrors it in the true surface, so that no light is lost (the header of the shader's
    surface setup). Cycles is darker by up to 16% of a block. With ours set to end those paths too
    (`--ours={"surface":"mitsuba"}` on the scene without the shiny layer) the difference beyond noise falls from
    5.5% to 1.9%.
  - The shiny layer of what is not metal: glTF gives its reflection by Schlick's formula from 4% head-on; Cycles
    uses Fresnel's own for the index 1.5, which reflects more at slanted angles. On the shiny balls that is a ring
    at each ball's rim (up to +2.6% a block), and it goes away with Fresnel's formula in ours (tried, not kept). In
    Sponza, lit by bounces only, it adds up to +12% of a block.
  With diffuse surfaces only the two renderers agree within 1.4% a block, without a pattern.
- **Where the two mean different things**, not chased: sheen (Cycles has a fibre model of its own, glTF Charlie's
  distribution), iridescence (Cycles's thin film is a formula of its own), anisotropy (the highlights have
  another shape; which side of the import that comes from was not looked into), the clear coat's and the specular layer's Fresnel
  (as the shiny layer above).
- **Kept: Schlick's formula for the shiny layer.** glTF is the reference for what a material means, and three.js
  and three-gpu-pathtracer read it the same way.
- **Open, after the speed stage: rough glass.** Glass of roughness 0.5 and 0.8 is up to 10% brighter in Cycles, the
  ball and the floor beside it. Both keep all light (ours within 0.02% in the white furnace), so they differ in
  where the light lost between facets is put back. The lead: Cycles follows the light from facet to facet (a
  random walk over the microfacets), so it may be the nearer one.
- **What `cycles.py` sets right in Cycles or its importer**, each seen as a difference first: lights without units
  (three.js's 1 is the importer's unitless mode, not its watts); a spot's fade (the importer sets it from the
  angles' ratio, glTF fades between their cosines); a one-sided surface is not there from behind (Cycles draws both
  sides); glass without a thickness is a thin wall (the importer leaves it solid); a solid's absorption
  (glTF: the colour after the distance; the importer's numbers mean another curve, which left red glass pale);
  colour textures of 8 bits (Cycles mixes neighbours before taking the colour out of its sRGB coding, which
  darkened the board texture by 3.4%; they go in decoded). And what three.js's exporter leaves out: a surface with
  its back side only (the triangles are turned), the point a texture turns about (goes into the offset), rectangle
  lights (passed beside the file). A point light's range is not in the comparison (no scene here
  uses one).
- Not compared: the caustic scenes (Cycles finds those paths from the eye only), and anything with a second set of
  uvs.

Pictures (ours, Cycles, where they differ by block: red where Cycles is brighter, full colour at 20%):
`out/show/cycles/`.

## Stage 3b, first part: texture maps and the dielectric's shiny layer

Added: the normal texture (its frame made from each triangle's uvs), the metallic-roughness texture, the emissive
texture (a textured light is still sampled as a light), and glTF's dielectric: a shiny layer over the diffuse part
that reflects 4% at normal incidence, with the specular factor to weaken it or switch it off. No surface loses
light (the next section).

On scenes that use them (1280×720, 8 bounces, 64 samples, each renderer against its own 1,024 samples, as the
held-out scenes are measured; `measure.ts materials`):

| | Shiny balls | Glass balls (16 bounces) | Layer balls | Coat balls | Sheen balls | Blend panes | Film balls | Board panels | Brushed balls | Sponza with the materials its file has |
|---|---|---|---|---|---|---|---|---|---|---|
| TGP: time × relMSE × 1,000 (time, relMSE) | 3.9 (2.0 s, 0.0019) | 29.0 (3.5 s, 0.0083) | 3.5 (1.8 s, 0.0020) | 11.6 (2.2 s, 0.0053) | 8.1 (2.1 s, 0.0038) in one run, 9,677 (relMSE 4.5) in another: see the section on sheen | 3.8 (2.1 s, 0.0018) | 5.6 (2.0 s, 0.0029) | 1.42 (1.2 s, 0.0012) | 24.7 (2.2 s, 0.0114) | 6.3 (6.4 s, 0.00098) |
| Ours | 0.53 (0.55 s, 0.00095) | 8.0 (1.0 s, 0.0080) | 0.71 (0.51 s, 0.0014) | 1.77 (0.61 s, 0.0029) | 0.63 (0.54 s, 0.0012) | 1.16 (0.53 s, 0.0022) | 0.56 (0.53 s, 0.0011) | 0.19 (0.31 s, 0.00062) | 4.8 (0.61 s, 0.0080) | 1.28 (1.2 s, 0.0011) |
| The long renders, ours against TGP: mean | +0.01% | −0.14% | +0.02% | −0.45% | −0.11% | −0.005% | +0.04% | −0.001% | −0.02% | +0.03% |
| The long renders: relMSE | 0.00014 | 0.00096 | 0.00018 | 0.00076 | 0.00056 | 0.00022 | 0.00062 | 0.00008 | 0.00096 | 0.00015 |
| The long renders in 80×80 blocks: the block furthest off | 0.1% | −2.0% (the thin-walled ball) | +0.15% | −11.2% (the coated glass ball: see the section on the layer and the coat; the others within 0.2%) | −10.3% (glass under sheen) and +6.5% (smooth sheen): see the section on sheen | 0.16% | +3.7% (see the section on iridescence) | 0.06% | −0.37% | +14.9% (a dark one; half the blocks within 1.0%) |

- Shiny balls (`trial/src/material-scenes.js`): 15 dielectric balls from nearly smooth to rough on a shiny floor.
  Glass balls: ten balls of glass on a white floor (the section on glass below).
  Sponza with its maps: 69 textures (color, normal, roughness with metalness), 379 MiB of GPU memory at the peak
  against 203 MiB with the color textures only: every texture takes a layer as large as the largest.
On scenes that do not use them, the shader before against the shader now, in turn, six rounds, time for a sample:

| | Before | Now | |
|---|---|---|---|
| Cornell box, 1280×720, 8 bounces | 26.8 ms | 26.5 ms | −1.0% |
| Sponza (base), roulette from bounce 2 | 34.0 ms | 34.3 ms | +0.9% |

- Inside the noise (rounds of one variant spread by 0.5% to 1.5%). The features stand behind an override constant
  set from the scene (see below), so a scene without them runs a shader without them.
- Sponza with its maps against Sponza without: 2.22 s against 2.19 s for 64 samples. What the maps cost where
  they are used is about 1%.

Checks of the new code:

- The shader against TypeScript on the scene that has all of it (`materials` in `test-scenes.ts`: bumps, a
  roughness texture, metal in stripes, the shiny layer, a textured light): random numbers 0 differ, BSDF within
  6e-5, first hit the same triangle in every pixel, one whole sample differs in 93 of 65,536 pixels. With the CPU
  reference at the same seed and 64 samples: 54 pixels differ, means +0.000004% apart. Dropped 0, cut off 0.
- The lights are found alike by sampling them, by scattering into them and by both, on that scene too
  (`pathtracer.test.ts`); the normal texture's x bends the normal along u and its y up the image.
- No Mitsuba reference for these yet.

**The shader is built for the scene, and the last bits depend on what is built in.** The same scene always gets the
same shader, so everything under "The same bits" below holds as before, on the new scene too. But the Cornell box
drawn by the shader with every feature built in is not the same bits as by its own shader: 20% of the numbers
differ, by at most 4e-7 of their value (6e-7 with textures), the mean by 6e-8 %. No feature's code runs for it;
the compiler rounds the rest differently once the code is there. So the rule "a feature's switch changes no bit of
a scene that does not use it" cannot be kept with override constants on this GPU. What holds: one scene, one
shader, the same bits; a scene that gains a feature may change in the last bits everywhere.
The owner settled it so: the override constants stay, and the rule is "one scene, one shader, the same bits"
(cut up differently, stopped and gone on, in a worker). A difference no person can see is no reason to give up
speed.

## No light lost at surfaces

Three places lost light that a real surface, and three.js-style renderers, do not lose. All three now keep it:

- Metal: light that meets a second microfacet was lost (a third of it on the roughest metal). The single reflection
  is scaled up by what a table says is missing (Turquin 2019): white metal sends back everything.
- The dielectric's layer: glTF's formula as written lost light on rough surfaces and gained up to 11% at low
  angles. The layer gets the same scaling, and the diffuse part under it gets exactly what the layer does not
  reflect of the light from the viewer's side (from the same table), as TGP and OpenPBR do.
- Shading normals (smooth meshes, normal textures): a path ended when the normal faced away from where it came, or
  sent it under the true surface. Now a normal that faces away is mirrored in the true surface, and so is a
  direction that goes under it. Chosen over bending the normal (Cycles, TGP) and over microfacet-based normal
  mapping (Schüssler 2017) because it is exact in the furnace, needs no second random walk, and costs one more
  BSDF evaluation only where the mirrored direction is above the shading horizon; against TGP's bending it leaves
  0.1% on the shiny balls and a few percent on Sponza's bumpiest walls (the table above). The two others were not
  built, so their speed is not measured here.
- `surface: 'mitsuba'` switches all three off and takes Mitsuba's masking: the Mitsuba comparisons below use it.

The furnace (`furnace_all`: white spheres of diffuse, rough metal, smoother metal under white sheen and a clear
coat, a layered dielectric with a tinted layer, rough solid glass and thin-walled glass over a floor whose normal texture tilts it
by 64°, under a sky of 1; 256×256): mean 1.0001 at 1,024 samples, every 16×16 block between 0.9980 and 1.0020. Drawn
as Mitsuba draws surfaces the mean is 0.851.

The table (32×32 entries over the cosine and the roughness) is within 0.2% of the exact value except at the corner
of the roughest surface seen head-on (0.35%). Its entries were 0.4% to 0.6% too high around a roughness of 0.3
while each was summed over a 48×48 grid of directions; the same number of directions spread by the golden ratio
gives 0.02%. That had cost the metal balls a part of their difference to TGP (below: −0.5% then, −0.24% now).

What it costs: time for 64 samples at 1280×720, roulette from bounce 2, each variant in turn, five rounds, medians.
A part's cost is the shader now against the shader with that one part taken out: its own code and the longer paths
it keeps alive.

| | Before | Now | | metal's part | the layer's part | the normals' part |
|---|---|---|---|---|---|---|
| Cornell box (uses none) | 951 ms | 962 ms | +1.2% | | | |
| Sponza, base | 2,134 ms | 2,177 ms | +2.0% | −0.5% | −0.4% | +3.0% |
| Sponza with its maps | 2,169 ms | 2,360 ms | +8.8% | +0.7% | +0.8% | +3.8% |
| Shiny balls | 907 ms | 967 ms | +6.6% | +1.3% | +3.4% | +9.0% |
| Metal balls | 1,278 ms | 1,342 ms | +5.0% | +3.4% | −1.3% | −1.4% |

- Rounds of one variant spread by 1% to 3%, so the Cornell box's +1.2% and the negative numbers are noise.
- Time × relMSE did not get worse with it (the tables above and below): the paths that now go on carry light.

## Glass

Added: glTF's transmission, index of refraction and volume. A material's `transmission` is the share of its
dielectric part that is glass in place of the diffuse part under the shiny layer.

- Solid glass: a rough boundary between two indices (Walter 2007) with Fresnel's exact formula on both sides, total
  reflection inside, and Beer's law along the way through (`attenuationColor`, `attenuationDistance`). Each crossing
  tints by the square root of the base color, so a ball tints once (as Cycles and TGP have it).
- Thin-walled glass (three.js: thickness 0 and no attenuation distance): light crosses without bending. It
  reflects and lets through what a smooth wall would, and what it lets through is blurred less than what it
  reflects (the roughness remapped as in Cycles and TGP).
- Neither loses light: solid glass is scaled by a second table (cosine × roughness × index, from outside and from
  inside), a thin wall by the first table at each of its two roughnesses. The furnace above has both.
- Light through glass reaches a surface by the paths that cross the glass; a shadow ray stops at glass, in TGP too.
  The roulette judges a path inside glass by the weight it will have outside (inside it is smaller by the index
  squared), which keeps a path from being ended for being inside.
- Not done: the index of refraction does not change the opaque dielectric's layer (4% as before); glass ignores
  the specular factor; a ball of glass inside another medium takes the indices as if in air.

Checks:

- Against Mitsuba (`glass_lit`: a ball of rough solid glass, index 1.5, over a white floor under a lamp and a dim
  sky; Mitsuba's `roughdielectric`): −0.008% over 16 seeds of 512 samples, 0 of 256 blocks off (the table below).
- The formulas, shader against TypeScript, glass in a third of the 4,096 cases (solid from outside and from inside,
  thin): within 3e-4. Without glass it was 6e-5; refraction divides by a small number where the index is near 1.
- The CPU reference does not draw glass (it holds the formulas only from here on): whole scenes with glass are
  checked against Mitsuba on the GPU.
- Against TGP on the glass balls (front row: solid and clear, roughness 0 to 0.8; back row: the index of water,
  attenuation, a tinted rough ball, a thin-walled ball, half glass over red): the means are 0.16% apart; in 40×40
  blocks half are within 0.03%, the balls within 1%, the thin-walled ball 2% to 4% darker in ours. Known
  differences: TGP takes Schlick's formula for the reflection from outside, ours Fresnel's.

What it costs a scene without glass: nothing measurable. The shader before against the shader now, in turn, six
rounds, 64 samples at 1280×720: Cornell box +0.1%, Sponza base +0.1%, Sponza with its maps −0.1%, shiny balls
+0.3%, metal balls −0.2% (rounds spread by 0.5%). The path's record stays 64 bytes: glass needed no new field,
since a hit from behind says the path is inside.

## The sky as a picture

Added: an environment map (`scene.environmentMap`: width, height, linear RGB as floats), equirectangular as three.js
lays it out, lighting the scene and seen behind it; `scene.environment` multiplies it.

- Sampled by what it has above its mean brightness: a row is picked by its share of that (with the sine of its
  height), then a column in the row, by two tables of running sums. A texel's brightness is spread over its
  neighbours as the bilinear lookup spreads it. Combined with the direction the surface scatters into by the power
  heuristic, as an emitting triangle is: the scattered directions bring the light of the texels at or below the
  mean, which are never picked ("Stage 4: speed" has what that gains).
- Which of the sky and the emitting triangles a point on a light is looked for in is drawn by the light each sends
  into the scene (the sky: what it has above its mean, through the disc the scene's sphere shows it).
- Stored with the tables as 32 bits a texel (9 bits a color, 5 for a shared exponent): no new binding, 6 storage
  buffers as before. Values above 65,408 are cut off. A 2048×1024 map takes 16 MiB with its sums.
- Not done: turning the map, a background other than the map that lights, filtering by the size of what is seen.

Checks:

- Against Mitsuba (`sky_lit`: a rough metal ball over a white floor under a sky with a sun 2,000 times as bright
  as the sky, 1024×512; Mitsuba's `envmap`): the row in the accuracy table below.
- The formulas, shader against TypeScript, 4,096 directions: the direction picked within 4e-7, its density within
  4e-7 of its value, the radiance within 5e-6, no direction placed in another texel.
- Against TGP on the sky balls (ten balls: diffuse, metal from roughness 0.15 to 0.8, shiny, glass, on a shiny
  floor): the long renders' means are 0.03% apart, 80×80 blocks within 1.1%.
- Straight up has no angle around, and `atan2(0, 0)` is not a number on this GPU: 10 samples of 500 million were
  dropped for it (a diffuse floor scatters exactly along its normal once in 17 million samples). Now 0 dropped.

Time × relMSE × 1,000 on the sky balls (1280×720, 8 bounces, 64 samples, `measure.ts lights`):

| | Sky balls |
|---|---|
| TGP | 397 (2.1 s, 0.193) |
| Ours | 378 (1.4 s, 0.264) |

- The error of both is fireflies: the sun seen in the smooth metal and through the glass, found from the floor by
  scattering alone. Without the brightest 0.1% of the pixels the relMSE is 0.017 (ours) and 0.013 (TGP) at 640×360.
  Neither renderer clamps or blurs here (TGP's `filterGlossyFactor` and clamps are off for the comparison).
- **How a renderer without a seed is measured was wrong for such a scene, and is changed.** TGP's 64 samples are
  the first 64 of its 1,024. A firefly in the 64 is in the long render too, at a sixteenth, so the pixel's
  reference was too bright and its relative error far too small: TGP's relMSE read 0.046 where it is 0.19. The
  factor (N + n) / (N − n) used before repairs the mean of the squared error and not its division by the
  reference. Now the 64 samples are held against the other 960 (the long render less its start), which share
  nothing with them, and scaled by (N + n)(N − n) / N² to what 1,024 samples of their own would give (0.4%). The
  held-out scenes and the materials' scenes are measured again this way: TGP's relMSE rose from 0.0102 to 0.0247
  on the dark rooms and from 0.0153 to 0.0215 on the metal balls, and stayed within 4% on the other four.
  Ours always had a long render of another seed.

What it costs a scene without a map: the shader before against the shader now, in turn, six rounds, 64 samples at
1280×720: Cornell box 0.0%, metal balls +0.4%, Sponza base +1.4%, Sponza with its maps +0.1%, shiny balls −4.4%
(faster; why is not known: no code that runs for it changed).

## Lights without a size

Added: point, spot and directional lights (`scene.lights`), with three.js's numbers: a point or spot light's
intensity in candela falling by the square of the distance (never taken under 0.1 of a unit, and fading to
nothing at the light's range where it has one), a spot's cone with an edge that fades by a smoothstep on the
cosine, a directional light's color × intensity as what arrives on a surface facing it. `extractScene` reads them
from a three.js scene. No ray sees a point or a spot light: it lights surfaces, and a mirror shows nothing of it.
A directional light has the sun's size (a disc 0.53° across; `extractScene`'s `sunAngle` for another, 0 for none):
a ray that meets nothing on its way to the disc sees it, so the camera, a mirror and glass show it.

- At each point of a path one of them is picked by what each sends to that point (its light there, times the
  cosine on an opaque surface), with one shadow ray; that is beside the ray to an emitting triangle or the sky, not
  in place of it. Every light is looked at for each pick: fine for the handful a scene has, not for hundreds.
- The first version put them among the emitting triangles and picked by power alone. On the lamp balls that was 8
  times noisier than TGP (relMSE 1.58 against 0.21): the spot light gives 7% of the three lights' power
  and most of the light inside its cone, so it was picked seldom where it mattered most. TGP weighs its lights at
  the point; now ours does.
- Not done: a decay other than 2; a spot light's radius and IES profile (TGP has them).

Checks:

- Against Mitsuba (`lamps_lit`: a rough metal ball over a white floor under a dim sky, a point light, a spot light
  with a hard edge and a directional light; Mitsuba's `point`, `spot` and `directional`): the row in the accuracy
  table below.
- The formula, shader against TypeScript, 4,096 points and five lights (with and without a range and a fading
  edge): direction within 2e-7, what arrives within 2e-4 of its value.
- Against TGP on the lamp balls (the sky balls' ten balls, the glass at roughness 0.3, under a warm point light, a
  spot light with a fading edge and a directional light): the long renders' means are 0.01% apart.
- Through nearly smooth glass (roughness 0.05) a light without a size is found by a few samples in thousands, in
  ours and in TGP alike: at 1,024 samples blocks beside the glass ball were 30% to 60% apart between two seeds of
  ours. That is why the lamp balls' glass is rougher than the sky balls'.

Time × relMSE × 1,000 on the lamp balls (1280×720, 8 bounces, 64 samples, `measure.ts lights`):

| | Lamp balls |
|---|---|
| TGP | 470 and 558 in two measurements (2.1 s; 0.219 and 0.257) |
| Ours | 479 (1.4 s, 0.347) |

- TGP's renders of this scene are not the same from run to run, so its 64 samples are held against its whole long
  render, as ours are, and its number moves from one measurement to the next.

What it costs a scene without such lights: nothing that shows: Cornell +0.2%, shiny balls 0.0%, metal balls +0.1%, Sponza 0.0% with and without its maps (64 samples, 1280×720, six runs each way against the commit before).

## The layer's index of refraction and colour, and a clear coat

Added:

- The dielectric's layer reflects head-on what Fresnel gives for the material's index of refraction (it was 4%,
  the value for 1.5, whatever the index), times `specularColor` (glTF's specular colour factor), never above 1,
  times the specular factor; at grazing angles the specular factor alone. The diffuse part under it gets, colour by
  colour, what the layer does not reflect.
- `clearcoat` and `clearcoatRoughness` (glTF's clearcoat): a layer of its own roughness over everything else, 4%
  head-on times its strength. What is under it gets what the coat does not reflect of the light from the viewer's
  side; the coat is picked for a sample by what it reflects against the brightness of what is under it.
- `extractScene` reads them from three.js (`ior`, `specularColor`, `clearcoat`, `clearcoatRoughness`). glTF's
  emissive strength needs nothing: three.js holds it as the emissive intensity, which was read already.
- Not done: the coat's own normal (it takes the surface's shading normal, so a normal map bends the coat too), the
  coat's textures, the specular textures.

Checks:

- Against TGP, 512 samples at 640×360 in 40×40 blocks. Layer balls (five indices from 1.2 to 2.4 and five tints):
  mean +0.02%, every block within 0.26% for r, g and b alike (two seeds of ours: 0.22%). Coat balls (the coat over
  black, red, gold, blue at half strength and glass, and from smooth to rough over grey): every block within 0.6%
  but those of the coated glass ball.
- **Coated glass is 2% to 11% darker in ours, on purpose.** TGP adds the coat's reflection and lets the light
  through the glass as if there were no coat, so coated glass gives back more light than it gets. In ours what the
  coat reflects is taken from what goes through.
- The furnace (`furnace_all`) now has the tinted layer with an index of 1.8 and a coat over the smoother metal:
  mean 1.0001 at 1,024 samples, every 16×16 block between 0.9980 and 1.0020.
- The formulas, shader against TypeScript: the row for the BSDF in the table below now has tinted layers in half
  of its cases and a coat on a third.
- The sampling test (`pathtracer.test.ts`): the density a direction is drawn with is the one reported, and a coat
  over white gives back between 99% and 101% of the light.

What it costs a scene without them (64 samples, 1280×720, six runs each way against the commit before): Cornell box
−0.1%, metal balls −0.7%, Sponza with its maps −0.2%, shiny balls +1.1% (the layer is now worked out for r, g and b).

## Anisotropy

Added: `anisotropy` and `anisotropyRotation` (glTF's anisotropy): the facets are rougher along one direction on the
surface (the texture's u, turned by the angle), which draws highlights out across it. Along it their α is roughness²
carried towards 1 by anisotropy², across it roughness², as three.js and TGP have it. For the metal, the dielectric's
layer and solid glass (reflected and let through); not the clear coat, not a thin wall's way through. `extractScene`
reads it. Not done: its texture.

- Check against TGP (`brushed_balls`: steel with an anisotropy from 0.2 to 1; the direction turned by 0.8 and by a
  quarter turn; gold, a red dielectric and solid glass): 512 samples at 640×360 in 40×40 blocks, every block within
  0.6%; the long renders, every 80×80 block within 0.37%.
- **Light is not kept exactly here, in ours as in TGP.** The tables that give back the light lost between facets
  hold one roughness; with two α they are read, as TGP reads its own, at the roughness whose α² is the mean of the
  two squared. Worked out for a white metal: with α of 0.3 and 0.6 it gives back 92% to 106% of the light by the
  direction it is seen from; with 0.2 and 0.7, 88% to 107%; at the far end (0.09 and 1) 79% to 110%. A table for
  two α would keep it exactly; it would have four axes.
- The formulas, shader against TypeScript: one BSDF case in six has two α; within 4e-4 as before.

What it costs a scene without it (64 samples, 1280×720, six runs each way): Cornell box 0.0%, shiny balls +0.4%,
Sponza with its maps +0.1%.

## Where a texture is placed (glTF's texture transform), and the second set of uvs

Added: `transform` on a texture: the six numbers that take a point's (u, v) to where the texture is read (repeat,
offset, a turn about a centre). `extractScene` makes them as three.js does from a texture's offset, repeat, rotation
and center, or takes its matrix. A normal texture's frame turns with it.

- Check against TGP (`board_panels`: a board of squares with two coloured corners, on the floor repeated 6 by 6 and
  turned by 0.3, and on three panels as it is, repeated 2 by 3 with an offset, turned by 0.8 about its middle): 512
  samples at 640×360 in 40×40 blocks, every block within 0.24%; the long renders, every 80×80 block within 0.06%.
- A turned normal texture is not in a scene measured against TGP; the one sample of every pixel on the textured
  scenes (shader against TypeScript) is as before.
- What it costs a scene without it (64 samples, 1280×720, six runs each way): Cornell box −0.4%, shiny balls −0.6%,
  Sponza with its maps 0.0%.

**The second set of uvs is not read**, on purpose: in glTF it serves the occlusion texture and light maps, which a
path tracer does not use, and it would add six numbers to every triangle of every scene. Where a texture that is
used (base colour, normal, metallic-roughness, emissive) asks for the second set, `extractScene` throws and says
so, rather than read the first set and draw the texture in the wrong place.

## Iridescence

Added: `iridescence`, `iridescenceIor` and `iridescenceThickness` (glTF's iridescence): a thin film over the surface
that colours what the metal and the dielectric's layer reflect, by the angle (Belcour & Barla 2017, the formula
three.js and TGP have). `extractScene` reads it. Not done: the film on glass (TGP has it), its textures.

Where the film is worked out is a choice, and ours is three.js's, not TGP's:

- **Ours works the film out once at a point, for the direction it is seen from**, and puts the result in the place
  of what the surface reflects head-on. The rest of the surface's formulas are unchanged, so it still loses no
  light (the surface under the layer gets, colour by colour, what the layer does not reflect). This is how three.js
  draws it.
- **TGP works the film out for each facet** and dims the surface under the layer by the brightest of the film's
  three colours.
- On a smooth surface the two are the same thing. On a rough one the colours differ a little. One more difference:
  ours keeps Schlick's rise towards grazing angles, so where the film reflects less than that rise ours is brighter.

Check against TGP (`film_balls`: films from 150 to 750 nm over smooth black; a 400 nm film over smooth silver, over
rough gold, at half strength over red, with an index of 1.8, over rough grey): 512 samples at 640×360 in 40×40
blocks, mean +0.04%; most blocks within 2% in r, g and b; the thinnest film (150 nm) 3% to 9% brighter in red, the
film over rough gold up to 5% less blue. The long renders: mean +0.04%, the 80×80 block furthest off +3.7%.

The film's formula, shader against TypeScript, 4,096 cases: within 7e-6.

What it costs a scene without it (64 samples, 1280×720, six runs each way): Cornell box 0.0%, shiny balls −0.2%,
Sponza with its maps +0.1%.

## Surfaces that are partly there (glTF's BLEND)

Added: `blend` on a material. Its alpha (the material's times its texture's) is the share of rays the surface is
there for; for the rest it is not there, shadow rays included, so over many samples what is behind shows through by
1 − alpha. `extractScene` reads it from three.js's `transparent` and `opacity`.

- It is decided where a ray meets the triangle, in the search for the hit, as the alpha cutoff is: one random number
  for the ray and the triangle. The path takes no step for a surface it goes through, so going through costs no
  bounce and no extra pass over the paths.
- TGP dims a shadow ray by 1 − alpha for each such surface it crosses; ours lets it through or stops it. The mean is
  the same; ours is noisier in such shadows (relMSE 0.0022 against TGP's 0.0018 at 64 samples) and still ahead in
  time × relMSE (2.1 against 3.8).
- Not done: a surface that emits and is partly there (`prepareScene` refuses it, as it does with an alpha cutoff).

Check against TGP (`blend_panes`: three panes a quarter, a half and three quarters there, one behind the other, two
balls behind them, two balls that are partly there in front): 512 samples at 640×360 in 40×40 blocks, mean −0.001%,
every block within 0.6%; the long renders, every 80×80 block within 0.16%.

A first version of the scene had a ball with its front side only, a third there. Its shadow was 7% to 13% brighter
in ours: the difference that is already written down (in TGP a shadow ray stops at a missing side; here it stops
with the chance alpha at a side that for ours is not there). With both sides on every surface the two agree.

What it costs a scene without it (64 samples, 1280×720, six runs each way): Cornell box +0.2%, shiny balls 0.0%,
Sponza with its maps 0.0%.

## Sheen

Added: `sheenColor` and `sheenRoughness` (glTF's sheen): the glow of a cloth's fibres where light skims the surface,
over the surface and under the clear coat. The lobe is the one three.js and TGP have ("Charlie", Estevez & Kulla
2017, with their numbers). `extractScene` reads it (three.js's sheen times its sheen colour). Not done: its textures.

How much reaches the surface under the sheen is where ours leaves TGP, on purpose:

- **Ours takes from the surface under it what the sheen reflects, by a table of the lobe's own albedo** (a third
  number in the table the facets have, for the view direction and the sheen's roughness; for a tinted sheen the
  brightest of its three). White sheen over a white surface gives back all the light: the furnace holds.
- **TGP (as three.js) takes a fitted formula's value, and the smaller of what it gives for the view direction and
  for the light's.** The fit is up to 0.07 off the lobe's albedo either way (0.2 off for a smooth sheen seen
  head-on), and taking the smaller of the two darkens the surface under the sheen further. So TGP's sheen balls
  lose light: ours are 1% to 6% brighter (the 6% on the smoothest sheen).
- With TGP's rule put into our shader for a trial, ours and TGP agree in every block within 1.1% (512 samples,
  640×360, 40×40 blocks; TGP's noise), so the lobe itself is the same in both.
- **Glass under sheen is 3% to 10% darker in ours**, as glass under a coat is: TGP lets the light through the glass
  as if there were no sheen.
- Where the lobe alone would reflect more than all the light (smooth sheen at grazing angles), ours scales it down
  to all of it.

Checks:

- The furnace (`furnace_all`) has white sheen over the smoother metal under its coat: mean 1.0001, every 16×16
  block between 0.9980 and 1.0020 at 1,024 samples; no sample dropped.
- The formulas, shader against TypeScript: a quarter of the BSDF cases have sheen; within 4e-4 as before.
- The sampling test: the density is the one reported; white sheen over white gives back 98% to 101% (the table is
  weighed between its entries).

TGP's noise on the sheen balls: it does not pick directions by the sheen, and single pixels come out hundreds of
times too bright (one of 787 where the long render's brightest is 50). One run of 64 samples had relMSE 0.0038
(0.0029 without its ten worst pixels), the run `measure.ts` made 4.5. Ours picks the sheen with a cosine-weighted
direction by the share it reflects: relMSE 0.0012.

What it costs a scene without it (64 samples, 1280×720, six runs each way): Cornell box −0.5%, shiny balls −0.7%,
Sponza with its maps 0.0%.

## One side or two, light from both sides, and rectangles of light

Added:

- `side` on a material: the one side it has. For a ray that meets the other side the surface is not there, and
  that holds for every ray, a shadow ray too. Without it a surface has both sides, as before.
- `emitsBothWays` on a material: emission leaves the back too. Without it only the front emits, as before.
- `extractScene` reads three.js's `side`: FrontSide and BackSide become one side (solid glass keeps both: light has
  to come out of it, and TGP does the same), and a surface emits on every side it has, as in three.js. Until now
  every surface taken from three.js had two sides and emitted from its front.
- `scene.areaLights`: a rectangle of light that is light only, as three.js's RectAreaLight is in TGP and as
  Cycles's area lamp is. It is no surface: the camera does not see it, every ray crosses it (shadow rays too), and
  a path that crosses it from the side it shines to takes its light, weighed against finding that point from the
  path's last point. It is looked for as the emitting triangles are (it is two of them in the list of lights);
  crossings are found by testing each segment of a path against every such light, which suits a few of them.
  `extractScene` reads a RectAreaLight as one. A panel that glows and can be seen is a mesh with an emissive
  material.

What this changes in what was measured before:

- **The dark rooms were an easier scene in ours than in TGP.** Their lamp is a two-sided square 1 mm under the
  ceiling. In three.js and TGP it shines up too, and a thin bright rim of ceiling around it lights the room; ours
  left that out. With it the long renders are 0.02% apart (they were 0.7% apart, which the scoreboard put down to
  something else) and ours is five times noisier on this scene than it was: relMSE 0.027, as TGP's 0.025. Time ×
  relMSE on the dark rooms: 39 against TGP's 81, not 7.6.
- The other scenes' numbers move by what the test costs: see below.

Where ours differs from TGP, on purpose, and what was tried:

- **A shadow ray and a surface's missing side.** In TGP a shadow ray stops at a one-sided surface from either side,
  while the path's own ray goes through from the side that is not there. So how much light crosses such a surface
  depends on which of the two found it. In ours no ray sees the missing side. Seen in a first version of the open
  room: the ground outside it was 20% to 47% brighter in ours, lit through the walls by the lamp inside.
- A first version drew the area light as a black surface that emits and that the camera sees. In the open room
  that made the inside 4% darker than TGP's (the light hung under a pale ceiling and kept the ceiling's light from
  the room). The owner chose the light without a surface.
- Not done: TGP's `visibleToCameraRays` (a light the camera does see) and its round area light.

Check against TGP (`open_room`: a room whose walls have their inner side only, seen from outside through the near
wall; inside a rectangle of light hanging under the ceiling, a panel that emits both ways, a screen with one side
that the camera sees only in a metal ball, and two balls; no shadow ray crosses a missing side):

- 512 samples at 640×360, 40×40 blocks: mean +0.01%, every block within 0.6% (two seeds of ours: within 0.3%;
  TGP is the noisier).
- Long renders: mean +0.01%, every 80×80 block within 0.2%, relMSE between them 0.0005.

Time × relMSE × 1,000 on the open room (1280×720, 8 bounces, 64 samples, `measure.ts lights`):

| | Open room |
|---|---|
| TGP | 24.2 (2.1 s, 0.0115) |
| Ours | 3.2 (1.0 s, 0.0031) |

What the test costs: a scene taken from three.js now has it wherever a material has one side or a light emits both
ways, which is most scenes. 64 samples, 1280×720, six runs each way against the commit before: Cornell box −0.1%,
Sponza without maps +0.1% (neither has such a material), shiny balls +1.9%, metal balls +2.0%, Sponza with its
maps +2.9%. The rectangles of light cost a scene without them nothing (Cornell box 0.0%, shiny balls −0.1%, Sponza
with its maps −0.1%).

- The test is one multiplication and a comparison for each triangle a ray would hit (`det × side < 0`). Written as
  integers (`side != 0 && (det > 0) != (side == 1)`) the same test cost 8% to 13%, wherever the side was read
  from.

## Extensions: every Khronos sample model, three.js scenes, a lens, volumes

`measure.ts khronos` (each model drawn, beside three-gpu-pathtracer with `--tgp`), `measure.ts khronosCycles` (each
model against Blender 5.3's Cycles: the same camera and sky, 320×240, 256 samples, two seeds each, at most 8
bounces; the distance is how far 16×16 blocks are apart beyond what the two seeds' noise explains, in % of the
mean), `measure.ts media` (our own scenes of a medium against Cycles). The models are Khronos' glTF-Sample-Assets,
fetched by `assets.ts` and kept out of git. Measured 2026-12-15.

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
    CompareIridescence 27.3, SunglassesKhronos 13.2, IridescenceMetallicSpheres 10.0), anisotropy (another mapping of
    strength to the two roughnesses: CompareAnisotropy 11.9, AnisotropyStrengthTest 11.5, AnisotropyDiscTest 11.1,
    AnisotropyBarnLamp 8.6, CarbonFibre 8.1), sheen (microfibre against glTF's Charlie: ToyCar 10.1,
    ChairDamaskPurplegold 9.9, CompareSheen 8.9, SheenWoodLeatherSofa 7.1), KHR_node_visibility (not read:
    NodeVisibilityTest 27.1), the strength texture of scattering (not read: ScatterStrength 11.3), a point light's
    caustic through glass that Cycles does not find (LightsPunctualLamp 5.9), morphed normals
    (MorphPrimitivesTest 4.1), meshopt's colours (MeshoptCubeTest 5.0).
  - Ours differs by choice: where a normal map turns the shading normal far from the surface's, ours loses no light
    and Cycles does (NormalTangentMirrorTest 6.2, NormalTangentTest 5.0, CompareAlphaCoverage 6.1, MandarinOrange
    6.2: ours 2% to 4% brighter).
  - Not explained: CarConcept 5.6 (the windshield), VirtualCity 5.2 (rims of the towers), PrimitiveModeNormalsTest
    5.2 (besides its points and lines).
- **What was wrong and is now right** (before → after): a second set of uvs and vertex colours (BoxInterleaved 6.80
  → 0.07, MultiUVTest 2.79 → 0.08), colour under low alpha lost by the 2D canvas (CompareAlphaCoverage 10.5 → 6.1),
  unlit materials (UnlitTest 37.6 → 0.006), specular-glossiness (SpecGlossVsMetalRough 50.2 → 1.3), coloured rough
  metal's further bounces between facets as Cycles has them, the clear coat's own normal (ClearCoatCarPaint 1.11 →
  0.27, ClearcoatWicker 6.26 → 3.79), a film on glass (SunglassesKhronos 47.4 → 13.2), diffuse transmission
  (DiffuseTransmissionTest 15.1 → 0.46, Teacup 13.8 → 3.1, Plant 1.3 → 0.86).
- **Beyond glTF**, each against a Cycles scene made for it:

| | Against Cycles |
|---|---|
| A thin lens (`Camera.lensRadius`, `focusDistance`; three-gpu-pathtracer's PhysicalCamera is read) | 0.04% beyond noise |
| A background apart from the light; a turned sky (three.js's `background`, `environmentRotation`) | 0.00% against the scene turned the other way |
| Scattering inside a solid (`medium_ball`, 512 samples) | ratio 1.0001, 0% beyond noise |
| Fog that fills the scene's box (`fog_room`, 1,024 samples; three.js's FogExp2) | ratio 1.002, 0.32% beyond noise |
| Diffuse transmission and scattering walls in a furnace (`far_furnace`) | mean 1.0001, blocks 0.9986 to 1.0030 |

- **Dispersion** has no reference in Cycles. Against three-gpu-pathtracer at 2,048 samples (rms of the blocks'
  red − blue differences, % of the mean; noise between seeds 1.8 to 2.5): CompareDispersion 10.4 without → 4.4
  with, DragonDispersion 1.7 → 2.5, DispersionTest 1.4 → 2.7; mean brightness within 0.3%. Ours follows the
  extension's three indices for r, g and b; three-gpu-pathtracer samples the spectrum, so fringes differ in colour.
- **Limits of what is drawn:**
  - Scattering solids: no light is looked for inside the medium, so dense media are grainy (256 samples show it);
    an object inside the medium is reached as through clear space; scattering events do not count as bounces (at
    most 1,024 between two surfaces).
  - Diffuse transmission: shadow rays do not pass such a surface; what lies behind a leaf is lit by paths that
    cross it.
  - Fog: ends at the scene's box grown by 1% of its diagonal (light from the sky must get in); three.js's
    exp(−(density·d)²) is drawn as exp(−density·d); the fog gathers no photons, so under a light without a size
    a shaft of light seen through glass or in a mirror is not drawn.
  - Dispersion: a path carries one of r, g, b after the first dispersive glass, so colour noise is higher
    (CompareDispersion at 128 samples: relMSE 0.61 → 1.28).
- **What a scene that uses none of it pays:** each feature is behind a bit of `FEATURES`. The bench's 16 scenes
  (`bench.ts`, 5 runs each) keep their bits through diffuse transmission, scattering, dispersion and fog, and
  through the lens, background, turned sky, coat normal and film on glass before them (each scene rendered by the
  renderer before and after in one page); the time for a sample is +0.4% as a geometric mean, single scenes −1.2%
  to +2.8%, which is what two takes of one build differ by. Sponza's bits changed once, with its texels: textures
  are now read through WebGL2, exact, where the 2D canvas lost colour under low alpha.

## A feature the scene does not use: what it costs before any is written

Measured before stage 3b, to decide how the shader takes on more materials. Stand-ins for normal, roughness and
emissive maps, clearcoat, sheen and transmission (about 60 lines of WGSL, five texture reads) were put into the
shader behind a test of the material that is never true in these scenes, then behind an override constant set to 0.
1280×720, 8 bounces, time for a sample, median of 5, against the same shader without them:

| | Chromium, Cornell box | Chromium, Sponza | WebKit, Cornell box | WebKit, Sponza |
|---|---|---|---|---|
| Behind a test at run time | +2.5% | +1.6% | +3.2% | −0.4% |
| Behind an override constant that is 0 | +0.3% | −0.4% | 0.0% | −0.4% |
| The override constant set, the test still false | +2.6% | +1.2% | +2.5% | −0.6% |

- On the Cornell box the slowest run without the stand-ins is faster than the fastest with them, in both
  browsers, so the 2.5% to 3.2% is real; on Sponza the runs overlap. Code that never runs costs up to 3% for this much of it, and stage 3b adds more than this.
- An override constant takes all of it back. So the features of stage 3b each go behind one, set from what the
  scene uses when the pipeline is made; the source stays one text. Not measured: a larger path record (the stand-ins
  kept its 64 bytes).
- The rule that goes with it is "one scene, one shader, the same bits": a feature's switch may change the last
  bits of a scene that does not use it (see the section above).

## Held-out scenes: measured, never used to choose a change

Three scenes that stress what the Cornell box and Sponza do not (`trial/src/held-out.js`). The changes above were
chosen on the Cornell box and Sponza before these scenes existed, and no change is made, kept or dropped because of
a number here. 1280×720, 64 samples, times as medians of 3 (MU: of 2), `measure.ts heldOut`.

- Dark rooms: two closed rooms and a doorway, one small light in the far room, the camera in the near one; 16
  bounces. Everything seen is lit by light that bounced several times.
- Metal balls: 15 metal balls from nearly smooth to rough on a metal floor, a lamp and a dim sky; 8 bounces.
- Field: 1,000 balls (352,000 triangles) on a plane under a white sky, some of them metal; 8 bounces.

Each renderer is held against its own render of 1,024 samples (ours: with another seed), so the number is noise
alone. The reason: there is no reference from outside for these scenes, and a reference from another renderer
would count as error what the renderers draw differently. TGP and MU take no seed and their 64
samples are the first 64 of their long render (two renders give the same bits). TGP is held against the other 960
samples of its long render (the section on the sky as a picture). MU's numbers are from before that: scaled by
17/15, which is too low where a scene has fireflies, as the dark rooms and the metal balls have.

Time × relMSE × 1,000 (time, relMSE):

| | Dark rooms | Metal balls | Field |
|---|---|---|---|
| TGP | 81.1 (3.3 s, 0.0247) | 53.7 (2.5 s, 0.0215) | 4.3 (2.3 s, 0.0019) |
| MU | 78.4 (6.4 s, 0.0123) | 54.4 (4.8 s, 0.0114) | 13.5 (5.9 s, 0.0023) |
| **Ours** | 39.2 (1.5 s, 0.0268) | 16.6 (1.4 s, 0.0121) | 1.23 (0.78 s, 0.0016) |
| Ours, independent random numbers | 36.5 | 19.5 | 2.49 |
| Ours, each object an instance | 65.6 | 25.7 | 2.08 |
| Ours, no roulette | 37.1 | 15.7 | 0.70 |

The dark rooms' numbers are with the lamp shining both ways, as three.js has it (the section on one side or two).
Before that ours drew an easier scene there: 7.6, and 8.1, 13.3 and 10.1 for the three rows under it. MU's row was
measured before and is not comparable on that scene for the reason given above.

What each kept change does on them:

- Keeping the light at surfaces (measured while the dark rooms' lamp shone one way): 7.9 to 7.5 on the dark rooms,
  1.22 to 1.21 on the field, and worse on the metal balls, 15.6 to 16.2 (5% more time for the same noise).
- Sobol sequence: better on the metal balls and the field (by 15% and 50%). On the dark rooms it was 6% better with
  the lamp shining one way; with both it is 7% worse, on a scene whose error is now a few very bright pixels.
- Square root in the roulette, against the weight itself (measured while the lamp shone one way): better on all
  three (by 28%, 5% and 37%).
- One tree: better on all three (by 40%, 36% and 41%).
- **Roulette from the second bounce is worse than no roulette on all three**: by 6% on the dark rooms and on the
  metal balls and by 77% on the field (1.23 against 0.70), where most paths leave for the sky after a bounce or two
  and ending the others early saves little time for the noise it adds. It is better on the Cornell box and
  Sponza. Where the roulette starts is an option (`rrStart`); its default is 8, and the rows called "ours"
  start at 2 because TGP does. Nothing was changed for this.

How far the long renders are apart (ours against TGP's):

| | Dark rooms | Metal balls | Field |
|---|---|---|---|
| Mean | +0.02% | −0.24% | +0.02% |
| relMSE | 0.0023 | 0.0014 | 0.0002 |

- Metal: 5.5% apart while ours lost the light between microfacets, 0.24% now; in 80×80 blocks ours is 0 to 1.1%
  darker, most on the roughest balls.
- The dark rooms were 0.7% apart while ours left out the light from the lamp's back. (The trial found TGP 0.56%
  above Mitsuba on the Cornell box, whose lamp is also a two-sided square 1 mm under the ceiling: likely the same
  light, not checked.)

## Sponza: 1280×720, at most 8 bounces

262,267 triangles, 25 color textures. Drawn alike by all three (`sponza_base` in `trial/src/runner.js`): the white
sky only, and of each material its color, its color texture and its alpha cutoff, on a diffuse surface.

| | Ours, no roulette | Ours, roulette from bounce 2 | TGP | MU |
|---|---|---|---|---|
| Time for a sample, median of 5, ms | 129 | 34 | 96 | 414 |
| Scene ready, ms | 430 to 580, and 150 to take it from three.js | the same | 610 to 620 | 130 to 140 |
| Peak GPU memory, MiB | 203 | 203 | 450 | 253 |
| 64 samples: time, ms | 8,270 | 2,180 | 6,060 | 27,170 |
| 64 samples: relMSE against the other's 1,024 samples | 0.00030 | 0.00044 | 0.00050 | 0.00144 |
| Time × relMSE (lower is better) | 2.5 | 0.96 | 3.0 | 39 |

- There is no reference from outside for this scene. Ours and MU are held against TGP's render of 1,024 samples, TGP
  against ours; the two long renders differ by 0.01% in the mean and by a relMSE of 0.00004, which is the floor of
  the row.
- The same bits on this scene (320×180, 16 samples): a second run, in a worker, cut up differently, stopped and gone
  on. Dropped 0, cut off 0.

## Cornell box: 1280×720, at most 8 bounces

The renderers in turn, five rounds, 256 samples each after 4 warm-up samples, no read-back.

| | Ours, no roulette | Ours, roulette from bounce 2 | TGP | TGP, independent random numbers | MU |
|---|---|---|---|---|---|
| Time for a sample, median (min to max), ms | 26.5 (26.3 to 26.6) | 14.5 (14.4 to 14.6) | 25.1 (24.6 to 25.4) | 23.7 (23.5 to 24.6) | 36.4 (36.3 to 36.6) |
| Peak GPU memory, MiB | 70 | 70 | 308 | 308 | 127 |
| Scene ready, ms | 2 | 2 | 8 | 7 | 22 |

- Our shader is ready in 12 to 14 ms. TGP's and MU's are not measured apart from their first samples.
- With the limits and features faked down to the defaults: ours 26.9 ms a sample.

What is matched and what is not:

- Russian roulette: TGP's starts at the second bounce (the chance is not ours: its is Cycles', ours is the square
  root of the largest channel of the path's weight, at most 0.95). "Ours, roulette from bounce 2" starts where
  TGP's does.
- Random numbers: both use a Sobol sequence by default. "TGP, independent" switches TGP to its PCG numbers.
- Not matched: how often the canvas is drawn while rendering; MU's settings (its defaults).

## Time to the same error: Cornell box, 256×256, at most 32 bounces

relMSE against Mitsuba 3 at 16,384 samples; time for the render alone. One run each, so differences under about 10%
mean nothing.

| Samples | | Ours, no roulette | Ours, roulette | TGP | TGP, independent | MU |
|---|---|---|---|---|---|---|
| 64 | ms | 298 | 168 | 348 | 349 | 371 |
| | relMSE | 0.0038 | 0.0060 | 0.0104 | 0.0139 | 0.0084 |
| 256 | ms | 1,156 | 644 | 1,099 | 1,051 | 1,493 |
| | relMSE | 0.00077 | 0.0013 | 0.0025 | 0.0037 | 0.0019 |
| 1,024 | ms | 4,594 | 2,520 | 4,050 | 3,751 | 5,857 |
| | relMSE | 0.00020 | 0.00034 | 0.00070 | 0.00109 | 0.00054 |
| 1,024 | time × relMSE | 0.92 | 0.85 | 2.8 | 4.1 | 3.2 |

## Accuracy against Mitsuba 3 and the CPU reference

256×256, at most 64 bounces, surfaces drawn as Mitsuba draws them (`surface: 'mitsuba'`) on the scenes that have a
reference and on the textured Cornell box, as the renderer draws by default on the last two. Ours: 16 seeds of 512 samples; the error bar is
the spread of the seeds together with Mitsuba's own error, which is taken from its two renders (4,096 and 16,384
samples).

| Scene | Mean | Against Mitsuba | Mitsuba against itself (4,096, other seed) | Blocks off | Against the CPU reference, same seed, 64 samples | Dropped, cut off |
|---|---|---|---|---|---|---|
| Cornell box | 0.41856 | −0.0024% (0.6 errors) | +0.005% | 0 of 256 | 11 pixels differ, mean −0.00005% | 0, 0 |
| White furnace, diffuse | 0.999976 | −0.0005% (1.0 errors) | −0.0008% | 0 | 18 pixels, −0.0004% | 0, 0 |
| White furnace, rough metal | 0.94475 | −0.0002% (0.2 errors) | −0.002% | 0 | 27 pixels, −0.0004% | 0, 0 |
| Rough metal, lit | 0.26639 | +0.0031% (0.6 errors) | +0.007% | 0 | 16 pixels, −0.0008% | 0, 0 |
| Rough glass, lit | 0.26814 | −0.0080% (0.7 errors) | +0.026% | 0 | not drawn | 0, 0 |
| Rough metal under a picture of the sky | 1.43047 | +0.0008% (0.2 errors) | +0.008% | 1 (+0.20%, a block of the floor beside the ball, where Mitsuba's two renders are 0.11% apart) | not drawn | 0, 0 |
| Rough metal under a point, a spot and a directional light | 0.54960 | +0.017% (1.9 errors) | +0.017% | 0 | not drawn | 0, 0 |
| Cornell box with textures | 0.36131 | no reference | | | 11 pixels, −0.00002% | 0, 0 |
| Cornell box with stage 3b's materials | 0.43667 | no reference | | | 53 pixels, +0.00001% | 0, 0 |
| White furnace, every kind of surface | 1.00012 | no reference; the sky is 1 | | | not drawn (glass) | 0, 0 |

- All means are inside ±0.1%, and nearer to Mitsuba than Mitsuba's second render is.
- Blocks: the image in 16×16 blocks of 16×16 pixels. A block is off when its mean is further from Mitsuba's than 3.6
  errors (what 3 errors are with a spread known from 16 seeds) and than 0.1% of the value.
- Against the CPU reference: the same seed gives the same samples, so the images are compared pixel by pixel
  (65,536 pixels; "differ" is more than 0.1% of the larger of the value and 1). The few that differ are paths that
  32-bit and 64-bit arithmetic send two ways at an edge.
- Drawn as Mitsuba draws it, the diffuse furnace is 0.99997 and not 1, here and in Mitsuba (0.99992 at the sphere's
  face): where the direction sampled about the smoothed normal falls below the real surface of a triangle the path
  ends. The rough-metal furnace is 0.915 at the sphere's face in both: the light lost between microfacets. As the
  renderer draws by default both are 1 (`pathtracer.test.ts`, and the furnace of every kind of surface).
- Textures and cutouts have no Mitsuba reference yet. They are checked against the CPU reference (above and below)
  and, on Sponza, against TGP (means 0.01% apart).

## The shader against TypeScript (Chromium; the ten scenes)

| Check | Result | Limit |
|---|---|---|
| Random numbers, 4,096 cases | 0 differ | 0 |
| BSDF value and density, 4,096 cases: a third glass, half with a tinted layer, a third under a clear coat, a quarter with sheen, a sixth with two α | within 4e-4 | 1e-3 |
| The sky as a picture, 4,096 directions: the direction picked, its density, the radiance | within 4e-7, 4e-7 and 5e-6 | 1e-4 |
| Lights without a size, 4,096 points: the direction to the light, what arrives | within 2e-7 and 2e-4 | 1e-3 |
| The thin film, 4,096 cases: what it makes the surface reflect head-on | within 7e-6 | 1e-3 |
| First hit, 65,536 pixels (with cutouts in the textured scene) | same triangle in all, or in all but one | 99.9% |
| One whole sample of every pixel (not the scenes with glass, a picture of the sky or lights without a size) | 1 to 10 pixels of 65,536 differ by more than 1e-4; 93 on the scene with stage 3b's materials | under 1% |

## The same bits (Cornell box, 256×256, 64 samples)

Each of these gives the image of the first run bit for bit, on the same machine and browser:

- a second run
- in a worker, with an OffscreenCanvas
- slices of 4,096 paths; a path for every pixel and the whole pool a dispatch; pools of 10,000 and of 1,024 paths;
  a pool of 7,777 paths with slices of 1,024; a time budget of 2 ms
- stopped after 5 passes, read back, and gone on in a new device
- stopped on the way to 32 samples (after 5 passes, and after 40) and then taken to 64
- reached 16 samples at a time; reached 5 samples at a time with a pool of 10,000 paths
- limits faked down to the defaults
- the scenes with textures and with stage 3b's materials, cut up differently

Another seed gives another image.

## Other engines

| | WebKit 27.2 | Chromium without a GPU (SwiftShader), 64×64 |
|---|---|---|
| Shader against TypeScript | as Chromium | BSDF sampling within 1.3e-3; one sample differs in 76 of 4,096 pixels (2%) |
| Second run, in a worker, cut up differently, stopped and gone on | same bits | same bits |
| Dropped, cut off | 0, 0 | 0, 0 |

- Unverified on real devices: no phone has drawn it. `trial/phone.html` is the page for that (README.md); until
  then WebKit on the Mac is the check.

## The pool of paths, and how the work is cut up (time and memory only; the image is the same)

The kernels hold a fixed number of paths, 524,288 unless the schedule says otherwise (`Schedule.poolPaths`): 34 MB
of paths and 50 MB of what the kernels leave for each other, whatever the image's size. A group of 64 threads has
one 8×8 block of pixels at a time and takes the next when all the block's pixels have their samples (the kernel
`plan`, once a pass). Before, a render held a path for every pixel, up to the 1.4 million a buffer of the default
limits holds: 147 MB at 1,280×720, 224 MB at 3,840×2,160.

ms a sample by the paths of the pool (16 samples at 1,280×720, median of 3; 8 samples at 3,840×2,160, the faster
of 2), and the peak of the GPU's buffers. One session, the form before measured in it:

| | 65,536 | 131,072 | 262,144 | 524,288 | 1,048,576 | before: a path for every pixel |
|---|---|---|---|---|---|---|
| The textured panels, 1,280×720 | 5.57 | 4.59 | 4.43 | 4.61 | 4.85 | 5.08 |
| The glass balls | 20.5 | 17.2 | 16.3 | 16.3 | 16.7 | 17.3 |
| The sky balls (with the light's kernel) | 63.4 | 57.0 | 56.4 | 55.5 | 53.8 | 55.5 |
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
  work left. Measured: a list for each pass takes 1.5% to 5% longer; a read-back for each list 2% to 3% longer
  than one for four (the GPU has no work for most of a millisecond); a pass that finds no work costs about 50 µs.
- **Samples reached one at a time** (16 steps, 1,280×720): the textured panels 6.06 ms a sample (before 6.47), the
  glass balls 22.0 (22.8), Sponza 34.2 (35.3). Each step ends with a read-back.
- **Within a step** the blocks are finished one after another, so a render stopped part-way has pixels with
  different numbers of samples. A caller that shows the image as it gathers asks for a few samples at a time:
  between two calls every pixel has the same number.
- **The wait for the first two samples** in a new page, compiling included: the textured panels 59 ms, the glass
  balls 111 ms, the sky balls 372 ms, the small lamp's caustic 257 ms. As before within its spread (back to back,
  twice each: the glass balls 120 and 123 ms against 122 and 112, the caustic 272 and 258 against 267 and 311,
  the sky balls 387 and 382 against 386 and 363).
- **What still grows with the image**: the image's sums, 16 bytes a pixel (133 MB at 3,840×2,160; a buffer of the
  default limits holds 8.3 million pixels); where the light's kernel works, its sums (32 bytes a pixel) and its
  photons (24 bytes a pixel). A render with caustics at 3,840×2,160 is refused: its sums are 265 MB and a buffer
  holds 128 MiB.
- **Unverified**: other GPUs. A smaller one may do as well with a smaller pool; no phone has run it.
- The Cornell box, 1,280×720, ms a sample, median of 3 (`measure.ts schedule`): the default 17.3; a pool of 65,536
  paths 21.3, of 131,072 18.4, of 262,144 18.1; a path for every pixel 19.2; the default pool in slices of 65,536
  paths 27.1.
