# Scoreboard

Ours against three-gpu-pathtracer 0.0.31 (TGP) and MuTracer 0.4.0 (MU), written from `out/measure.json`
(`measure.ts`).

- Measured 2026-12-13 and 14 on an M2 Max, Chromium 159.0.8154.6 (headless, Metal), WebKit 27.2 (Playwright)
- Code: the commit that holds this file
- MuTracer is no longer measured: its numbers here are from 2026-12-13 (commit ad7ccace) and stay as they were
- Stage: 3b, first part. Diffuse, emissive and rough-metal surfaces, the dielectric's shiny layer; textures for
  color, normal, roughness with metalness, and emission; alpha cutouts; triangle lights and a constant sky; scenes
  taken from three.js

## Where ours stands

- Ahead: least time to a given error on the Cornell box and on Sponza (0.30 and 0.32 of TGP's) and on the three
  held-out scenes; the seed is an argument; runs on the default limits with 6 storage buffers and no optional
  feature; no dependency; no bias switched on by default; within 0.003% of Mitsuba on the four scenes that have a
  reference; checkpoint and resume give the same bits; least GPU memory.
- Level: Sponza is ready in 0.6 to 0.7 s (taking it from three.js and preparing it), as TGP's is. MU's is ready in
  0.13 s.
- Not there yet: transmission, clearcoat, sheen and the other glTF extensions, lights other than emitting triangles
  and a constant sky, back faces of one-sided materials. TGP and MU have them.
- Not known: how it runs on a phone. No real device has drawn it; WebKit on the Mac is the check.

## Time × relMSE (lower is better): the number the experiments lower

Seconds × relMSE × 1,000 for one render, times as medians of 3 (`measure.ts efficiency`). Cornell box: 256×256, 32
bounces, 1,024 samples, against Mitsuba. Sponza: 1280×720, 8 bounces, 64 samples, ours against TGP's 1,024 samples and
TGP against ours. Ours with Russian roulette from the second bounce, as TGP has it.

| | Cornell box | Sponza |
|---|---|---|
| TGP | 2.88 (4.1 s, 0.00070) | 3.00 (6.0 s, 0.00050) |
| Ours at stage 3a (independent numbers, roulette by the weight) | 1.73 (2.0 s, 0.00086) | 8.45 (5.2 s, 0.00162) |
| + Sobol sequence, Owen-scrambled | 1.02 (2.1 s, 0.00048) | 5.71 (5.3 s, 0.00107) |
| + roulette by the square root of the weight | 0.85 (2.5 s, 0.00034) | 2.71 (6.2 s, 0.00044) |
| + the scene as one mesh under one tree (**ours now**) | 0.85 (2.5 s, 0.00034) | 0.96 (2.2 s, 0.00044) |

The first and the last row are from the last full run; the three between were measured as each change was made.
Ours now, with one thing switched back (the same run):

| | Cornell box | Sponza |
|---|---|---|
| independent random numbers | 1.67 | 2.08 |
| no roulette (every path to the last bounce) | 1.49 | 2.72 |
| each object an instance with its own tree | 0.85 | 2.73 |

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

## Stage 3b, first part: texture maps and the dielectric's shiny layer

Added: the normal texture (its frame made from each triangle's uvs), the metallic-roughness texture, the emissive
texture (a textured light is still sampled as a light), and glTF's dielectric: a shiny layer over the diffuse part
that reflects 4% at normal incidence, with the specular factor to weaken it or switch it off.

On scenes that use them (1280×720, 8 bounces, 64 samples, each renderer against its own 1,024 samples, as the
held-out scenes are measured; `measure.ts materials`):

| | Shiny balls | Sponza with the materials its file has |
|---|---|---|
| TGP: time × relMSE × 1,000 (time, relMSE) | 3.8 (2.0 s, 0.0019) | 6.6 (6.7 s, 0.00098) |
| Ours | 0.93 (0.92 s, 0.0010) | 2.4 (2.2 s, 0.0011) |
| The long renders, ours against TGP: mean | +3.6% | −0.9% |
| The long renders: relMSE | 0.0045 | 0.0002 |

- Shiny balls (`trial/src/material-scenes.js`): 15 dielectric balls from nearly smooth to rough on a shiny floor.
  Sponza with its maps: 69 textures (color, normal, roughness with metalness), 379 MiB of GPU memory at the peak
  against 203 MiB with the color textures only: every texture takes a layer as large as the largest.
- Ours is 3.6% brighter than TGP on the shiny balls. Ours takes glTF's formula as the specification writes it (the
  layer's share and the diffuse part's share are split by the microfacet the light meets), and that formula gives
  back up to 11% more than a white surface gets at low angles (`pathtracer.test.ts`). TGP is darker there. No
  reference from outside yet.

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
  6e-5, first hit the same triangle in every pixel, one whole sample differs in 73 of 65,536 pixels. With the CPU
  reference at the same seed and 64 samples: 45 pixels differ, means +0.00002% apart. Dropped 0, cut off 0.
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

**Where ours and TGP differ on Sponza with its maps.** The two long renders have means 0.9% apart, but away from
the sky ours is darker: in 80×80 blocks by 5% to 10% on most indirectly lit surfaces, 18.7% in the worst block
(a dark one). Taking the features off both renderers in turn (640×360, 256 samples, blocks of 40×40, median over
the blocks):

| Sponza with | ours against TGP, median block |
|---|---|
| color textures and cutouts only, diffuse | −0.5% |
| + normal, roughness and metalness textures (no shiny layer) | −3.5% |
| + shiny layer, roughness and metalness textures (no normal texture) | −3.3% |
| + shiny layer and normal texture, roughness 1 everywhere | −7.7% |
| all of it | −6.6% |

- Without the new features the two agree, so it is not the textures' reading, the cutouts or the tree.
- The shiny layer: ours is glTF's formula as written (Lambert under the layer, facets that scatter once), which
  loses light on a rough surface. TGP gives it back: a rough diffuse model that keeps its energy, the facets'
  lost light added again, the layer weighed by a table. TGP is nearer to what a real surface does here; this is
  the same question as the metal's lost energy, to be decided with it.
- The normal texture: a scattered direction that the bent normal sends under the true surface ends the path in
  ours (as Mitsuba does); TGP mirrors it back above the surface and bends the normal toward the viewer, so no
  light is lost. Neither is the physical answer; ours is the one a Mitsuba reference will agree with.
- The normal texture's direction is the same in both: where the sky lights the floor directly, what the texture
  changes in each pixel goes the same way in the two renderers (correlation 0.46, against 0.04 for noise).
- Each bounce loses a few percent, so the difference grows where the light arrives after many bounces: the dark
  blocks are the worst ones.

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
alone. The reason: there is no reference from outside for these scenes, and the three do not draw metal alike
(below), which a reference from another renderer would count as error. TGP and MU take no seed and their 64
samples are the first 64 of their long render (two renders give the same bits), which makes their relMSE about 12%
too low; the table has them corrected (× 17/15).

Time × relMSE × 1,000 (time, relMSE):

| | Dark rooms | Metal balls | Field |
|---|---|---|---|
| TGP | 35.9 (3.5 s, 0.0102) | 39.2 (2.6 s, 0.0153) | 4.2 (2.3 s, 0.0018) |
| MU | 78.4 (6.4 s, 0.0123) | 54.4 (4.8 s, 0.0114) | 13.5 (5.9 s, 0.0023) |
| **Ours** | 7.9 (1.5 s, 0.0054) | 15.6 (1.3 s, 0.0121) | 1.22 (0.74 s, 0.0016) |
| Ours, independent random numbers | 8.4 | 18.4 | 2.45 |
| Ours, roulette by the weight (the formula that was dropped) | 11.1 | 16.5 | 1.94 |
| Ours, each object an instance | 13.7 | 24.3 | 2.04 |
| Ours, no roulette | 10.5 | 14.4 | 0.70 |

What each kept change does on them:

- Sobol sequence: better on all three (by 6%, 15% and 50%).
- Square root in the roulette, against the weight itself: better on all three (by 28%, 5% and 37%).
- One tree: better on all three (by 42%, 36% and 40%).
- **Roulette from the second bounce is worse than no roulette on two of the three**: by 8% on the metal balls and
  by 75% on the field (1.22 against 0.70), where most paths leave for the sky after a bounce or two and ending the
  others early saves little time for the noise it adds. It is better on the dark rooms (by 24%) and on the Cornell
  box and Sponza. Where the roulette starts is an option (`rrStart`); its default is 8, and the rows called "ours"
  start at 2 because TGP does. Nothing was changed for this.

How far the long renders are apart (ours against TGP's; against MU's it is the same within 0.1%):

| | Dark rooms | Metal balls | Field |
|---|---|---|---|
| Mean | −0.7% | −5.5% | −0.5% |
| relMSE | 0.0009 | 0.0078 | 0.0007 |

- On metal ours is darker: 5% on the rough floor and up to 25% on the roughest balls where they reflect each other.
  Ours agrees with Mitsuba's rough conductor (below), which does not give back the energy lost between
  microfacets; TGP and MU are brighter there. Which is right for glTF is a question for stage 3b; a Mitsuba
  reference for these scenes would settle the rest.
- The −0.5% to −0.7% on the diffuse scenes is the difference seen on the Cornell box in the trial (TGP and MU
  +0.56% to +0.58% against Mitsuba).

## Sponza: 1280×720, at most 8 bounces

262,267 triangles, 25 color textures. Drawn alike by all three (`sponza_base` in `trial/src/runner.js`): the white
sky only, and of each material its color, its color texture and its alpha cutoff, on a diffuse surface.

| | Ours, no roulette | Ours, roulette from bounce 2 | TGP | MU |
|---|---|---|---|---|
| Time for a sample, median of 5, ms | 128 | 34 | 94 | 414 |
| Scene ready, ms | 430 to 580, and 150 to take it from three.js | the same | 610 to 620 | 130 to 140 |
| Peak GPU memory, MiB | 203 | 203 | 425 | 253 |
| 64 samples: time, ms | 8,150 | 2,180 | 6,190 | 27,170 |
| 64 samples: relMSE against the other's 1,024 samples | 0.00030 | 0.00044 | 0.00050 | 0.00144 |
| Time × relMSE (lower is better) | 2.5 | 0.96 | 3.1 | 39 |

- There is no reference from outside for this scene. Ours and MU are held against TGP's render of 1,024 samples, TGP
  against ours; the two long renders differ by 0.07% in the mean and by a relMSE of 0.00004, which is the floor of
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

256×256, at most 64 bounces, Mitsuba's `roughconductor` masking. Ours: 16 seeds of 512 samples; the error bar is
the spread of the seeds together with Mitsuba's own error, which is taken from its two renders (4,096 and 16,384
samples).

| Scene | Mean | Against Mitsuba | Mitsuba against itself (4,096, other seed) | Blocks off | Against the CPU reference, same seed, 64 samples | Dropped, cut off |
|---|---|---|---|---|---|---|
| Cornell box | 0.41856 | −0.0024% (0.6 errors) | +0.005% | 0 of 256 | 11 pixels differ, mean −0.00005% | 0, 0 |
| White furnace, diffuse | 0.999976 | −0.0005% (1.0 errors) | −0.0008% | 0 | 18 pixels, −0.0004% | 0, 0 |
| White furnace, rough metal | 0.94475 | −0.0002% (0.2 errors) | −0.002% | 0 | 27 pixels, −0.0004% | 0, 0 |
| Rough metal, lit | 0.26639 | +0.0031% (0.6 errors) | +0.007% | 0 | 16 pixels, −0.0008% | 0, 0 |
| Cornell box with textures | 0.36131 | no reference | | | 11 pixels, −0.00002% | 0, 0 |
| Cornell box with stage 3b's materials | 0.43563 | no reference | | | 45 pixels, +0.00002% | 0, 0 |

- All are inside ±0.1%, and nearer to Mitsuba than Mitsuba's second render is.
- Blocks: the image in 16×16 blocks of 16×16 pixels. A block is off when its mean is further from Mitsuba's than 3.6
  errors (what 3 errors are with a spread known from 16 seeds) and than 0.1% of the value.
- Against the CPU reference: the same seed gives the same samples, so the images are compared pixel by pixel
  (65,536 pixels; "differ" is more than 0.1% of the larger of the value and 1). The few that differ are paths that
  32-bit and 64-bit arithmetic send two ways at an edge.
- The diffuse furnace is 0.99997 and not 1, here and in Mitsuba (0.99992 at the sphere's face): where the direction
  sampled about the smoothed normal falls below the real surface of a triangle the path ends, and that happens at
  the sphere's edge. On a sphere shaded flat it is exactly 1 (`pathtracer.test.ts`).
- The rough-metal furnace is 0.915 at the sphere's face in both: neither adds the energy lost between microfacets.
- Textures and cutouts have no Mitsuba reference yet. They are checked against the CPU reference (above and below)
  and, on Sponza, against TGP (means 0.07% apart).

## The shader against TypeScript (Chromium; the six scenes)

| Check | Result | Limit |
|---|---|---|
| Random numbers, 4,096 cases | 0 differ | 0 |
| BSDF value and density, 4,096 cases | within 6e-5 | 1e-4 |
| First hit, 65,536 pixels (with cutouts in the textured scene) | same triangle in all, or in all but one | 99.9% |
| One whole sample of every pixel | 1 to 5 pixels of 65,536 differ by more than 1e-4; 73 on the scene with stage 3b's materials | under 1% |

## The same bits (Cornell box, 256×256, 64 samples)

Each of these gives the image of the first run bit for bit, on the same machine and browser:

- a second run
- in a worker, with an OffscreenCanvas
- slices of 4,096 pixels with 1 segment a dispatch; the whole image with 32 segments; tiles of 10,000 pixels; tiles of
  7,777 pixels with slices of 1,024 and 3 segments; a time budget of 2 ms a dispatch
- stopped after 5 passes, read back, and gone on in a new device
- reached 16 samples at a time; reached 5 samples at a time in tiles of 10,000 pixels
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

## How the work is cut up (time only; the image is the same)

Cornell box, 1280×720, ms a sample, median of 3: one segment a dispatch 26.1; two 31.8; eight 48.8; thirty-two 45.3;
slices of 65,536 pixels 34.9; time budget of 30 ms 26.5. The renderer's defaults are one segment and the time budget.
