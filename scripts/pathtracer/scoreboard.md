# Scoreboard

Ours against three-gpu-pathtracer 0.0.31 (TGP) and MuTracer 0.4.0 (MU), written from `out/measure.json`
(`measure.ts`).

- Measured 2026-12-13 on an M2 Max, Chromium 159.0.8154.6 (headless, Metal), WebKit 27.2 (Playwright)
- Code: the commit that holds this file
- Stage: 3a (diffuse, emissive and rough-metal surfaces, triangle lights, a constant sky, color textures, alpha
  cutouts, scenes taken from three.js)

## Time × relMSE (lower is better): the number the experiments lower

Seconds × relMSE × 1,000 for one render, times as medians of 3 (`measure.ts efficiency`). Cornell box: 256×256, 32
bounces, 1,024 samples, against Mitsuba. Sponza: 1280×720, 8 bounces, 64 samples, ours against TGP's 1,024 samples and
TGP against ours. Ours with Russian roulette from the second bounce, as TGP has it.

| | Cornell box | Sponza |
|---|---|---|
| TGP | 2.87 (4.1 s, 0.00070) | 3.06 (6.1 s, 0.00050) |
| Ours at stage 3a (independent numbers, roulette by the weight) | 1.73 (2.0 s, 0.00086) | 8.45 (5.2 s, 0.00162) |
| + Sobol sequence, Owen-scrambled | 1.02 (2.1 s, 0.00048) | 5.71 (5.3 s, 0.00107) |
| + roulette by the square root of the weight | 0.85 (2.5 s, 0.00034) | 2.71 (6.2 s, 0.00044) |
| + the scene as one mesh under one tree (**ours now**) | 0.85 (2.5 s, 0.00034) | 0.97 (2.2 s, 0.00044) |

- Ours now reaches a given error in 0.30 of TGP's time on the Cornell box and 0.32 on Sponza.
- The Sobol sequence costs 2% of the time and roughly halves the error. The square root in the roulette keeps more
  paths: 15% more time, less than half the error on Sponza.
- One tree: the three.js scene is taken as one mesh in world space, each triangle naming its material, in place of a
  tree over 103 overlapping objects with a tree each. A sample of Sponza went from 96 ms to 35 ms. A scene that is
  to move keeps its instances (`extractScene(…, { instances: true })`) and the old speed.
- Kernel split: not done, because it has nothing to win here. Sponza has no shadow rays (the sky is its only
  light), a dispatch advances every path by one segment so all invocations do the same work, and a path that ends is
  replaced at once by the pixel's next sample, so no slot idles. The node layout: the two children of a node already
  sit side by side (one fetch of 64 bytes holds both boxes), so the layout itself had little to give; the tree over
  the instances was the cost.

The tables below this section were measured before these experiments, except where they say otherwise.

## Where ours stands

- Ahead: the seed is an argument; runs on the default limits with 6 storage buffers and no optional feature; no
  dependency; no bias switched on by default; within 0.001% of Mitsuba on the Cornell box (TGP and MU: +0.56% to
  +0.58% in the trial); checkpoint and resume give the same bits; least GPU memory; on the Cornell box, the least time
  to a given error.
- Behind: **on Sponza TGP reaches a given error in about 0.4 of our time** (below). A sample of ours costs less than
  TGP's, but carries about 3 times the error: TGP uses a Sobol sequence and a gentler Russian roulette. Our scene
  takes 2.0 s to get ready (TGP 0.6 s, MU 0.1 s).
- Not there yet: every material but the diffuse and the rough metal, the other maps (normal, roughness, emissive),
  lights other than emitting triangles and a constant sky. TGP and MU have them.

## Sponza: 1280×720, at most 8 bounces

262,267 triangles, 25 color textures. Drawn alike by all three (`sponza_base` in `trial/src/runner.js`): the white
sky only, and of each material its color, its color texture and its alpha cutoff, on a diffuse surface.

| | Ours | Ours, roulette from bounce 2 | TGP | MU |
|---|---|---|---|---|
| Time for a sample, median of 5 (min to max), ms | 415 (414 to 419) | 80 (80 to 81) | 95 (94 to 99) | 480 (473 to 481) |
| Scene ready, ms | 2,060 | 2,030 | 610 | 130 |
| Peak GPU memory, MiB | 203 | 203 | 425 | 253 |
| 64 samples: time, ms | 26,630 | 5,260 | 6,130 | 32,380 |
| 64 samples: relMSE against the other's 1,024 samples | 0.00083 | 0.00163 | 0.00058 | 0.00144 |
| Time × relMSE (lower is better) | 22 | 8.6 | 3.5 | 47 |

- There is no reference from outside for this scene. Ours and MU are held against TGP's render of 1,024 samples, TGP
  against ours; the two long renders differ by 0.07% in the mean and by a relMSE of 0.00013, which is the floor of
  the row.
- TGP has Russian roulette from the second bounce; ours without it follows every path to 8 bounces, which is why its
  sample costs five times as much. With roulette our sample is cheaper than TGP's and noisier.
- The same bits on this scene (320×180, 16 samples): a second run, in a worker, cut up differently, stopped and gone
  on. Dropped 0, cut off 0.

## Cornell box: 1280×720, at most 8 bounces

The renderers in turn, five rounds, 256 samples each after 4 warm-up samples, no read-back.

| | Ours | Ours, roulette from bounce 2 | TGP | TGP, independent random numbers | MU |
|---|---|---|---|---|---|
| Time for a sample, median (min to max), ms | 23.9 (23.3 to 24.4) | 11.3 (11.0 to 11.6) | 25.4 (23.7 to 26.7) | 25.5 (22.4 to 26.4) | 38.7 (36.1 to 39.0) |
| Peak GPU memory, MiB | 70 | 70 | 333 | 308 | 127 |
| Scene ready, ms | 2 | 2 | 8 | 8 | 22 |

- Our shader is ready in 10 to 14 ms. TGP's and MU's are not measured apart from their first samples.
- With the limits and features faked down to the defaults: ours 25.0 ms a sample.
- Our sample was 22.2 ms before textures; reading the material's texture number at each hit costs about 7%.

What is matched and what is not:

- Russian roulette: TGP's starts at the second bounce (the chance is not ours: its is Cycles', ours is the largest
  channel of the path's weight, at most 0.95). "Ours, roulette from bounce 2" starts where TGP's does.
- Random numbers: TGP's default is a Sobol sequence, ours are independent. "TGP, independent" switches TGP to its
  PCG numbers.
- Not matched: how often the canvas is drawn while rendering; MU's settings (its defaults).

## Time to the same error: Cornell box, 256×256, at most 32 bounces

relMSE against Mitsuba 3 at 16,384 samples; time for the render alone. One run each, so differences under about 10%
mean nothing.

| Samples | | Ours | Ours, roulette | TGP | TGP, independent | MU |
|---|---|---|---|---|---|---|
| 64 | ms | 272 | 138 | 408 | 395 | 390 |
| | relMSE | 0.0084 | 0.0131 | 0.0104 | 0.0139 | 0.0084 |
| 256 | ms | 1,063 | 518 | 1,103 | 1,045 | 1,547 |
| | relMSE | 0.0021 | 0.0033 | 0.0025 | 0.0037 | 0.0019 |
| 1,024 | ms | 4,190 | 1,985 | 4,135 | 3,845 | 6,186 |
| | relMSE | 0.00055 | 0.00085 | 0.00070 | 0.00109 | 0.00054 |
| 1,024 | time × relMSE | 2.3 | 1.7 | 2.9 | 4.2 | 3.4 |

- TGP's Sobol sequence is worth a factor of 1.6 in error here (0.00070 against 0.00109): ours has that to gain.

## Accuracy against Mitsuba 3 and the CPU reference

256×256, at most 64 bounces, Mitsuba's `roughconductor` masking. Ours: 16 seeds of 512 samples; the error bar is
the spread of the seeds.

| Scene | Mean | Against Mitsuba | Mitsuba against itself (4,096, other seed) | Blocks off | Against the CPU reference, same seed, 64 samples | Dropped, cut off |
|---|---|---|---|---|---|---|
| Cornell box | 0.41857 | +0.0004% (0.1 errors) | +0.005% | 1 of 256 | 7 pixels differ, mean −0.000003% | 0, 0 |
| White furnace, diffuse | 0.999976 | −0.0005% | −0.0008% | 0 | 14 pixels, −0.0004% | 0, 0 |
| White furnace, rough metal | 0.94475 | −0.0006% (0.6 errors) | −0.002% | 0 | 22 pixels, −0.0003% | 0, 0 |
| Rough metal, lit | 0.26639 | +0.001% (0.2 errors) | +0.007% | 0 | 10 pixels, −0.0005% | 0, 0 |
| Cornell box with textures | 0.36132 | no reference | | | 9 pixels, +0.00001% | 0, 0 |

- All are inside ±0.1%, and nearer to Mitsuba than Mitsuba's second render is.
- Blocks: the image in 16×16 blocks of 16×16 pixels. A block is off when its mean is further from Mitsuba's than 3.6
  errors (what 3 errors are with a spread known from 16 seeds) and than 0.1% of the value. One block in a thousand is
  expected off by chance; the one in the Cornell box is 3.9 errors and 0.16% off.
- Against the CPU reference: the same seed gives the same samples, so the images are compared pixel by pixel
  (65,536 pixels; "differ" is more than 0.1% of the larger of the value and 1). The few that differ are paths that
  32-bit and 64-bit arithmetic send two ways at an edge.
- The diffuse furnace is 0.99997 and not 1, here and in Mitsuba (0.99992 at the sphere's face): where the direction
  sampled about the smoothed normal falls below the real surface of a triangle the path ends, and that happens at
  the sphere's edge. On a sphere shaded flat it is exactly 1 (`pathtracer.test.ts`).
- The rough-metal furnace is 0.915 at the sphere's face in both: neither adds the energy lost between microfacets.
- Textures and cutouts have no Mitsuba reference yet. They are checked against the CPU reference (above and below)
  and, on Sponza, against TGP (means 0.07% apart).

## The shader against TypeScript (Chromium; the five scenes)

| Check | Result | Limit |
|---|---|---|
| Random numbers, 4,096 cases | 0 differ | 0 |
| BSDF value and density, 4,096 cases | within 6e-5 | 1e-4 |
| First hit, 65,536 pixels (with cutouts in the textured scene) | same triangle in all | 99.9% |
| One whole sample of every pixel | 2 pixels differ by more than 1e-4 (Cornell box), 3 (with textures), 0 elsewhere | under 1% |

## The same bits (Cornell box, 256×256, 64 samples)

Each of these gives the image of the first run bit for bit, on the same machine and browser:

- a second run
- in a worker, with an OffscreenCanvas
- slices of 4,096 pixels with 1 segment a dispatch; the whole image with 32 segments; tiles of 10,000 pixels; tiles of
  7,777 pixels with slices of 1,024 and 3 segments; a time budget of 2 ms a dispatch
- stopped after 5 passes, read back, and gone on in a new device
- reached 16 samples at a time; reached 5 samples at a time in tiles of 10,000 pixels
- limits faked down to the defaults

Another seed gives another image.

## Other engines

| | WebKit 27.2 | Chromium without a GPU (SwiftShader), 64×64 |
|---|---|---|
| Shader against TypeScript | as Chromium | BSDF sampling within 1.3e-3; one sample differs in 82 of 4,096 pixels (2%) |
| Second run, in a worker, cut up differently, stopped and gone on | same bits | same bits |
| Dropped, cut off | 0, 0 | 0, 0 |

- A phone has not drawn it yet: `trial/phone.html` is the page for that (README.md).

## How the work is cut up (time only; the image is the same)

Cornell box, 1280×720, ms a sample, median of 3: one segment a dispatch 24.1; two 28.3; eight 42.9; thirty-two 40.4;
slices of 65,536 pixels 32.6; time budget of 30 ms 24.5. The renderer's defaults are one segment and the time budget.
