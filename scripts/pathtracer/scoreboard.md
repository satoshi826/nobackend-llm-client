# Scoreboard

Ours against three-gpu-pathtracer 0.0.31 (TGP) and MuTracer 0.4.0 (MU), written from `out/measure.json`
(`measure.ts`).

- Measured 2026-12-13 on an M2 Max, Chromium 159.0.8154.6 (headless, Metal), WebKit 27.2 (Playwright)
- Code: the commit that holds this file
- Stage: 2 (diffuse, emissive and rough-metal surfaces, triangle lights, no textures). Sponza needs stage 3a.

## Where ours is better, and where it is not yet

- Better: the seed is an argument; runs on the default limits with 6 storage buffers; no dependency; no bias switched
  on by default; the Cornell box is 0.003% from Mitsuba (TGP and MU: +0.56% to +0.58% in the trial); checkpoint and
  resume give the same bits.
- Not yet: only the Cornell box and the sphere scenes are drawn. TGP and MU draw Sponza with textures; ours has no
  number there.

## Speed: Cornell box, 1280×720, at most 8 bounces

Three renderers in turn, five rounds, 256 samples each after 4 warm-up samples, no read-back.

| | Ours | TGP | MU |
|---|---|---|---|
| Time for a sample, median (min to max), ms | 22.2 (22.1 to 22.9) | 31.9 (26.6 to 33.3) | 39.6 (39.1 to 39.7) |
| Peak GPU memory, MiB | 70 | 308 | 127 |
| Shader ready, ms | 14 first, 24 median later | not measured apart | not measured apart |
| Sponza, time for a sample, ms | none yet | 113 to 129 (trial) | 392 (trial) |

- With the limits and features faked down to the defaults: ours 22.5 ms a sample.
- TGP's time in the trial was 24.2 ms; it was slower and less steady in this run.

Not matched between the renderers, so the row is a guide and not a ruling:

- Russian roulette: ours has none within 8 bounces here; TGP and MU use their own defaults.
- Random numbers: TGP uses a Sobol sequence, ours independent numbers.
- How often the canvas is drawn while rendering.

## Time to the same error: Cornell box, 256×256, at most 32 bounces

relMSE against Mitsuba 3 at 16,384 samples; time for the render alone. One run each, so differences under about 10%
mean nothing.

| Samples | Ours ms | Ours relMSE | TGP ms | TGP relMSE | MU ms | MU relMSE |
|---|---|---|---|---|---|---|
| 64 | 305 | 0.0084 | 492 | 0.0104 | 405 | 0.0084 |
| 256 | 1,105 | 0.0021 | 1,398 | 0.0025 | 1,627 | 0.0019 |
| 1,024 | 4,247 | 0.00055 | 5,122 | 0.00070 | 6,494 | 0.00054 |

## Accuracy against Mitsuba 3 and the CPU reference

256×256, at most 64 bounces, Mitsuba's `roughconductor` masking. Ours: 8 seeds of 1,024 samples; the error bar is
the spread of the seeds. CPU reference: 4 seeds of 64 samples.

| Scene | Mean | Against Mitsuba | Mitsuba against itself (4,096, other seed) | Against the CPU reference | Dropped, cut off |
|---|---|---|---|---|---|
| Cornell box | 0.41856 | −0.003% (0.6 errors) | +0.005% | +0.015% (0.5 errors) | 0, 0 |
| White furnace, diffuse | 0.999976 | −0.0005% | −0.0008% | −0.0004% | 0, 0 |
| White furnace, rough metal | 0.94475 | −0.001% (1.0 errors) | −0.002% | +0.002% (0.8 errors) | 0, 0 |
| Rough metal, lit | 0.26640 | +0.005% (1.1 errors) | +0.007% | +0.043% (3.5 errors) | 0, 0 |

- All four are inside ±0.1%, and no further from Mitsuba than Mitsuba's second render is.
- Sphere's face in the furnace (the four middle blocks): diffuse 0.99997 (Mitsuba 0.99992), rough metal 0.9152
  (Mitsuba 0.9150). The rough-metal furnace is below 1 in Mitsuba too: neither adds the energy lost between
  microfacets.
- Open: "rough metal, lit" is 3.5 errors from the CPU reference. The CPU's error bar comes from 4 seeds only and
  the GPU agrees with Mitsuba, so this is likely the bar being too small; more CPU seeds will settle it.
- Open: the blocks of 16×16 pixels. Further than 3 errors from Mitsuba: Cornell box 7 of 256, rough-metal furnace 4,
  lit rough metal 17, diffuse furnace 120. Eight seeds give a rough bar (about 5 of 256 are expected past 3), and in
  the furnace the spread is almost zero, so the bar there says little. The block test needs a better error estimate
  before it is a pass or fail.

## The shader against TypeScript (same in all four scenes, Chromium)

| Check | Result | Limit |
|---|---|---|
| Random numbers, 4,096 cases | 0 differ | 0 |
| BSDF value and density, 4,096 cases | within 6e-5 | 1e-4 |
| First hit, 65,536 pixels | same triangle in all | 99.9% |
| One whole sample of every pixel | 2 pixels differ by more than 1e-4 (Cornell box), 0 elsewhere | under 1% |

## The same bits (Cornell box, 256×256, 64 samples)

Each of these gives the image of the first run bit for bit, on the same machine and browser:

- a second run
- in a worker, with an OffscreenCanvas
- slices of 4,096 pixels with 1 segment a dispatch; the whole image with 32 segments; tiles of 10,000 pixels; tiles of
  7,777 pixels with slices of 1,024 and 3 segments; a time budget of 2 ms a dispatch
- stopped after 5 passes, read back, and gone on in a new device
- limits faked down to the defaults

Another seed gives another image.

## Other engines

| | WebKit 27.2 | Chromium without a GPU (SwiftShader), 64×64 |
|---|---|---|
| Shader against TypeScript | as Chromium | BSDF sampling within 1.3e-3; one sample differs in 82 of 4,096 pixels (2%) |
| Second run, cut up differently, stopped and gone on | same bits | same bits |
| In a worker | same bits | fails (`mapAsync`: the instance is gone) |
| Dropped, cut off | 0, 0 | 0, 0 |

- SwiftShader's arithmetic differs enough from TypeScript's to pass the 1% limit, so a CI job on it could check the
  bits and a looser limit, not the limits above.

## How the work is cut up (time only; the image is the same)

Cornell box, 1280×720, ms a sample, median of 3: one segment a dispatch 21.5; two 24.0; eight 35.1; thirty-two 31.7;
slices of 65,536 pixels 28.5; time budget of 30 ms 21.3. The renderer's defaults are one segment and the time budget.
