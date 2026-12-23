# The path tracer's structure: its borders, and what is left to do

`src/lib/pathtracer` was judged from zero ("if it were written today, knowing what it must do now, what would it
be?") and reshaped by a smaller refactor, not a rewrite. This file holds what a later change keeps to (the borders)
and what that refactor left open. What was done is in the code and in git.

## The borders

| Part | Holds | Must not know |
|---|---|---|
| **Description** (`scene.ts`, `extract.ts`, the glTF plug-ins) | what a scene and a camera are | trees, feature bits, the device |
| **Making ready** (`prepare.ts`, `geometry.ts`, `bvh.ts`, `layout.ts`; off the caller's thread by `preparing.ts`) | trees, tables, links, the scene's feature bits; a mesh's tree kept by what the mesh holds | the device, three.js, the camera, the options |
| **The scene on the device** (`gpu/scene.ts`) | the buffers and textures | the camera, the options, any technique, the pool |
| **The shader's library** (`gpu/wgsl/` except `path.ts`, `kernels.ts`, `light.ts`, `photons.ts`, `cache.ts`) | the walk, surfaces, materials, lights, sky, media, random numbers, the camera | a path's record, any kernel, any technique's share |
| **The eye's paths** (`gpu/pool.ts`, `gpu/kernels.ts`, `wgsl/path.ts`, `wgsl/kernels.ts`) | the pool, its kernels, a step, the counters, the cut of the work | how a technique stores anything |
| **A technique** (`gpu/light.ts` with `wgsl/light.ts` and `wgsl/photons.ts`; `gpu/cache.ts` with `wgsl/cache.ts`) | its buffers, its passes, its choice, its piece of a checkpoint, how its part joins the image | the other technique; how the pool is cut |
| **The still's driver** (`gpu/renderer.ts`) | the order of events for a sample, when a render starts anew, checkpoint, read, show | a technique's buffers or numbers; three.js |
| **The shot** (`shot.ts`) | what a user does around the renderer: steps of samples up to a count or a deadline, the lost device, the denoiser | kernels, features, the pool |

- Each kernel's bindings are stated once (`gpu/wgsl/bindings.ts`); the shader's declarations, the device's layouts
  and the bind groups are made from that.
- What a scene has (`FEATURES`) and what a camera and the options add (`RENDER`) are two words.
- The shell's `render` (`sandbox/view-3d.js`) and the editor's Render (`scripts/scene-editor/pathtracer.ts`) give
  the tracer the same things and both call `renderShot`: a change of what a picture is goes there, not into a user.

## What proves a change, and how speed is held

- **Same bits where no shader changes:** `bench.ts` compares each scene's hash with the one kept in
  `out/bench.json`.
- **Where a hash moves**, the bar is the scoreboard's for `COMPARING`: no pixel off by over 1e-2 of its value, the
  means by under 1e-6.
- **Speed:** `bench.ts`, sixteen scenes in one page, before and after. A change is kept when the geometric mean is
  within 1% and no scene is slower by more than 3% (two takes of one build differ by −1.2% to +2.8%).
- **The same bits within one program stay a rule** (`README.md`): however the work is cut, and nothing timed chooses
  a method.

## Left to do

| What | Why | Touches |
|---|---|---|
| **The scene written to the device in parts** | A scene that differs in one instance's place is uploaded whole again. With the instances' tree and the tables given a reserve in their buffers, a moved object is one small write. Animation frame by frame and a real-time version both need it | `gpu/scene.ts`, `prepare.ts` |
| **Textures by class of size** | Every texture takes a layer as large as the largest: eight of 1024² and one of 2048² (48 MiB of pixels) become 144 MiB | `gpu/scene.ts`, the shader's texture read |
| **The options apart** | `RenderOptions` still holds what only a comparison asks (`surface`, `sampler`, `features`) and constants every user passes the same (`rrStart`, `seed`, `frame`); the scripts and tests reach past `index.ts` into about twenty modules. A second entry for measuring would hold these | `scene.ts`, `index.ts`, the scripts' imports |
| **One tone mapping** | `render` shows the picture through three.js on a quad, the editor through `src/lib/scene/tone.ts`: two forms of the same formulas | `sandbox/view-3d.js`, `tone.ts` |
| **A scene's own HDR picture in `render`** | The editor lights a scene by the picture its environment names; `render` does not read it | `src/lib/sandbox/view-3d.on-use.ts` |
| **The light's choice from a counted cost** | `LIGHT_COST = 3` is a constant; in the corridor and the lit room a sample with the kernel costs 2.4 and 2.7 times, and the kernel is dropped where it would leave 1.08 and 1.22 times less error (2 of 14 choices wrong) | `gpu/light.ts`, `measure.ts` |
| **The replay of a sample** | `caustic_large` moves with single bright dots (0.98 to 3.9 times at 16 samples over six seeds). One sample run alone, with each technique's part written out, tells which of three causes it is | the measuring side, about 100 lines |
| **`advance()` in named parts** | 399 lines with 48 feature tests; the picking of a light is written twice (in fog, at a surface); a technique's share is open-coded in it. Kept only if the time holds: what is compiled sets both the bits and the time there | `wgsl/path.ts` |
| **The measuring code** | `measure.ts` (1,860 lines) defines `mean` five times, the loop of time × relMSE twice, the Cycles job three times; three programs drive the page; `trial/` keeps code no section calls (`driver.mjs`, `src/worker.js`, `runMU`, `py/analyze.py`, `py/compensated.py`, the empty plans) | `scripts/pathtracer` |
| **Both users in `measure.ts`** | That `render` and the editor's Render give the same picture was checked by scripts kept outside the repository (2026-12-23: five scenes, 0.2% to 0.4% of the pixels apart by 1 of 255). A section would keep it checked | `measure.ts` |

## Ideas for speed and accuracy

None is built; each says what it might bring and what would show it.

| Idea | What it might bring | What shows it |
|---|---|---|
| **The line of slots with work in steps of a few samples too** (today in steps of one; by the step's samples or by how full the pool is) | 5% to 19% of a sample reached two to four at a time in three scenes of five. First the passes of a step must be reckoned better than from the last step's passes a sample (a step's last passes do not grow with its samples): a step of many samples after a short one is given up to twice the passes it needs (the scoreboard's "Tried and not kept") | `bench.ts` with no scene slower; samples reached two, four and eight at a time |
| **The lines as long as the pool** (8 MB today, whatever the pool: the shader's struct is of one size) | 4 MB less at the default pool, 7.5 MB less at a pool of 65,536 paths; the kernels would be compiled once for each class of pool size | the peak of the GPU's buffers; the time to a new page's first picture |
| **Paths put in order before the walk** (by what they will hit or where they go) | not known. Up to half the time is threads of a group waiting for the others, but an order that is not the blocks' costs by itself (6% and 9% in two scenes of five along the line of slots with work), and what packs paths got none of the waiting back: an order would have to keep neighbours together | `bench.ts`; the count of nodes visited beside the time |
| **Samples where the picture is not yet still** (blocks that have settled stop; from counted spread, so two runs agree) | after the denoiser at most what four times the samples give: 15% to 45% less error at equal time (the scoreboard's "Not tried, and why"); 1.5 to 3 times less time only for pictures shown without the denoiser | the denoised relMSE at equal time against the long references; no border between blocks to see |
| **Counts kept on the device, the passes dispatched indirectly** | the wait for a read-back after every batch of lists, and the passes given beyond a step's last (about 50 µs each); needed by a driver for frames in any case | ms a sample with the read-back against a fixed number of passes |
| **A mesh's tree built on several threads** (the first levels on one, each part below on its own) | the trees are half or more of a large scene's wait before its first sample, on one thread: a third of that or less on eight | the time to make 2.8 million triangles ready; the same tree by hash |
| **The cuts of the links chosen from a part of them** (each ball still around all of its triangles) | 2.5 s of the 7.6 s that 2.8 million triangles of glass and mirrors take to be made ready; nothing where the links are few | that time; the balls beside today's, and a caustic's picture at equal samples |
| **The two tables of lost light carried as bytes** (they are the same for every scene; the glass's is made only where a scene has glass) | 0.1 to 0.2 s of the 0.4 s a small scene waits to be made ready in a new page, and `render` makes a new page for each line: 3% to 7% of a line of 3 s, 1% to 2% at the default size and samples; about 0.1 MB more to download | the time from a scene's upload to its first sample in `render` |
| **The kernels compiled while the scene is made ready** (what a scene uses is known from its materials and lights before its trees are) | 0.1 s of a new page's first picture: the device has no work while the worker builds | the time from a shot's start to its first sample |
| **What stands still as one mesh, what moves as instances** | a moved object without a new tree and without the 3 times of instances everywhere | Sponza with one object moved: ms a sample and ms to make ready |
| **A tree over the lamps** | scenes with many lamps: less error at the same time; nothing with few | a scene of 100 lamps and more, error at equal time |
| **Large pictures in tiles** | caustics at 3840×2160, refused today (sums of 265 MB over a buffer's 128 MiB); memory bounded for any size | that picture renders; its time beside four of 1920×1080 |
| **Guides that see through glass with more samples** | the denoiser leaves sparkles inside clear glass, where its guides are noisy at 16 samples | the roughness of a patch inside a glass ball, before and after |
| **Probes for what none covers** (fog and scattering, photons, the cache, textures, shading) | a wrong formula found by a function's test, not by a whole picture against Cycles | the count of functions probed; one planted error in each found |

Path guiding is left out: it is large, and nothing measured says where the eye's paths lose to it.

## A real-time version

Weighed as background; nothing here builds it.

- **The same engine under a second driver, not a renderer of its own.** The scene on the device, the walk, the
  materials, the lights, the random numbers and the kernels that follow a path are shared.
- **What a second driver needs that the still's has not:** a fixed list of passes with no read-back, the sample's
  number from the frame, a frame's picture with what a filter needs (colour of the first surface, normal, depth,
  motion, roughness) instead of sums; passes of its own for reservoirs of lights, the last frame brought to this
  one and a filter over space and time (all 8 storage buffers of a stage are taken in the eye's kernels); a scene
  that changes in milliseconds (the first row of "Left to do").
- **What a frame might cost** (an estimate, not a measurement): a pass of camera rays on Sponza takes 6 to 7 ms on
  this machine, and a bounce's rays keep a group's threads about half as busy. A first hit by rasterizing, one
  bounce and a shadow ray at each end would then be 12 to 20 ms at 1280×720 and 3 to 5 ms at 640×360, before the
  filter.
- **The lint rule `pathtracer-is-carried`** forbids any import of the path tracer today: the shared shaders would
  become a part of their own, or the rule changes. The owner decides.

## Decisions still the owner's

- **The editor's Render in the app.** It is on the dev page only (`scripts/scene-editor`).
- **The real-time version** as above, and whether `src/lib/realtime` may use the shared shaders.
- **Which rows of the two tables are worth doing**, and in what order.

## Decided by the owner

- **64 samples by default** (2026-12-23; 256 before), now that the picture is denoised: the scoreboard's "Denoising"
  has what fewer samples cost in error, and "A new page's first picture" what a `render` line takes at 64, 256 and
  1,024. A file that says its samples keeps them.
- **The day's exposure** (2026-12-23): a scene under the day's sky that sets no exposure is shown half a stop up
  with the sun at 40° or higher, a stop up at 7° or lower, and smoothly between (`exposureOf` in
  `src/lib/scene/model.ts`: `render`, the editor's preview and final picture, and the file's 3D view have it from
  there). The sky itself stays as it is (its haze and its far ground were the other choices); any other light is
  shown as it is, and an exposure a scene sets is the one used.
