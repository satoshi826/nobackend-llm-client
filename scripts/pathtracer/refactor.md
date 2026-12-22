# The path tracer, written today: a design

A judgement of `src/lib/pathtracer` from zero ("if it were written today, knowing what it must do now, what would it
be?") and a proposal. Design only: no source was changed and nothing ran on a GPU; "How this was made" at the end
says what was read and what was measured. The owner decides before any code.

## In short

- **Most of it would be written the same way today.** The scene's description, the records' layouts, the trees, the
  walk through them, surface → shading → BSDF, the pool of paths with its small kernels, the sums that give the same
  bits: each is what won a measurement (`scoreboard.md`, "Tried and not kept"). About 9,000 of the 12,000 lines stay
  as they are.
- **What would not is the top and the edges:**
  1. One class runs everything about a render (`gpu/renderer.ts`, 863 lines, four lifetimes).
  2. A technique (the light's kernel, the cache of light) has no border: its parts are in that class, in the eye's
     path and in five shader modules.
  3. A scene is made ready and sent to the device whole, on the caller's thread, at every change.
  4. Each of the two users wrote the rest of a renderer around it, differently, so the same scene is lit differently
     by `render` and by the editor; neither has a denoiser.
  5. The measuring code repeats itself.
- **The proposal is a smaller refactor:** steps 0 to 9, each leaving everything working; nothing in the hot kernels
  is rewritten before step 8.
- **What it brings:**
  - `render` and the editor give the same picture of the same scene.
  - Scenes over 300,000 triangles are traced, and the page does not stand still while a tree is built.
  - A moved object or a changed material costs milliseconds to make ready, not a new tree and a new upload (measured
    below: 7 to 12 ms against 1,320 ms on the CPU side).
  - With a denoiser in the product, the wait for a clean picture is about a fifth (Sponza: 4 samples denoised in
    0.48 s are about as near the reference as 64 samples in 2.4 s).
  - The next technique or material feature is added in one place; `FEATURES` has room again.
  - The editor's rendering is checked on a GPU, which it never was.
- **It does not make the code much shorter:** about 850 lines go, about 700 come. What changes is where things are.
- **The light real-time version as this tracer under other settings:** it holds for the engine and does not hold for
  the word "settings". It is a second driver and about 1,500 new lines around the same kernels, not a third
  renderer. See its section.

## Two things this task was told that the code corrects

- **The size.** `src/lib/pathtracer` is 11,990 lines in 48 files, not about 18,000: shaders 3,757, tests 1,468, the
  CPU reference 924, the test scenes 372, the device's side 1,249, the rest (description, extraction, trees, tables)
  about 4,200. With `scripts/pathtracer` (about 3,700 lines of TypeScript) and `sandbox/view-3d.js` it comes near
  18,000.
- **Hole 1 is closed.** The one kernel for a whole segment, chosen by a timing at a render's start, is no longer in
  the code: `scoreboard.md` lists both under "Tried and not kept" (slower in fourteen of sixteen scenes; the two
  forms differed in the last bit of 1 to 7 pixels of 65,536 under a picture of the sky). The code has `plan`,
  `trace`, `shade` and `shadow` only, and the time a pass took sets only how the work is cut (`fitBudget`).

## What stays, and why

| What | Why it is right |
|---|---|
| The scene as plain typed arrays (`scene.ts`), three.js read by shape (`extract.ts`) | no GPU, no three.js import; goes through a worker's message as it is |
| The records stated once (`layout.ts`), the shader's reads made from them | TypeScript and WGSL cannot disagree on an offset |
| Two levels of trees, binned SAH with cuts of the space, built in TypeScript | the time of a sample follows the nodes visited, so the tree's quality is speed |
| Everything as one mesh by default | Sponza: 33 ms a sample against 96 ms with each object an instance |
| `Hit → surfaceAt → shadingAt → scatter`, with one function knowing how the buffers hold a surface | already the border a second user of the materials needs |
| A pool of paths and three small kernels | one kernel for the segment was 33% slower |
| A feature behind an override constant, one set of kernels for each set of features | code that is not there costs nothing; read at run time the same switches cost up to 3% |
| A pixel's samples added in their order; the light's sums as integers added atomically | the same bits however the work is cut, which is also what makes a sample replayable |
| The choices of method from counted numbers, never from time | two runs give the same picture |
| "Tried and not kept" | the reason most of the odd-looking things below are not touched |

What looks odd and stays:

- **A path of 64 bytes with its state packed into bits of one word** (`Path.status`: scatterings, wavelength, share,
  two flags).
  - A path of 128 bytes cost 13%.
- **The sample's number read from the pixel's sum** (`u32(accum[pixel].w)`).
  - It is what lets any cut of the work give the same sample to the same pixel. A driver for frames will want it
    from the frame instead; that is one line in `plan`, left for then.
- **Shaders as TypeScript strings.**
  - The layouts, the feature tests and the kernels' assembly are TypeScript values; a file format of its own would
    need the same machinery again.
- **The guides' kernel, apart from the others** (`gpu/wgsl/guides.ts`, 16 rays a pixel through mirrors and glass).
  - A denoiser wants the colour and normal of what is seen in a mirror, which the first hit does not give.
- **The light's kernel as one large kernel** while the eye's are small.
  - Nothing measured says the split wins here; it is the first idea in the list at the end.
- **The CPU reference drawing only opaque surfaces under lamps of triangles** (it refuses 17 of the 32 feature bits).
  - It says so itself; the rest is checked function by function and against Mitsuba and Cycles. Widening it would
    cost about as many lines as it has.
- **`fitBudget` reading the clock.**
  - It sets the length of a list and of a slice, which the bits do not depend on.

## What is wrong, by what the code shows

### 1. One class, four lifetimes

`Renderer` (`gpu/renderer.ts`) holds, in one object:

- the device's things (layouts, modules, the uniform block);
- the kernels, compiled for each set of features (three maps of promises);
- the scenes on the device (`scenes`, a `WeakMap` by the `Scene` object, line 268);
- the render in progress (`Render`, over twenty fields: the image, the pool, the kernels in use, the light's work,
  the cache's work, how far it is, what was chosen, what was dropped).

`render()` is one loop in which these happen in turn: the light's choice, a stretch of the light's kernel, a step of
the pool, the cache's merge, the cache's choice. A checkpoint mirrors nine pieces of this state by hand. Each of the
four lifetimes ends differently (never, with the features, with the scene, with the camera or options), and the
class decides all four with one key (`JSON.stringify([camera, { ...options, samples: 0 }])`) and one `release()`.

### 2. A technique has no border

The light's kernel, counted:

- **Its sums meet the image in five places:** `read()` (line 811), `present()` (841) with the `PRESENT` shader,
  `judged()` (711), `leaveLight()` (765), `checkpoint()` (825). Four of them work out `sumUnit(…)` again.
- **Its share of a path is open-coded in the eye's path:** 35 of the 440 lines of `gpu/wgsl/path.ts` name the share
  or one of the four numbers that mean its states (32764 to 32767), about 60 with what decides who owns a lamp's
  light; `has(FEATURE_CAUSTICS…)` stands 16 times in `path.ts` and 4 times in `kernels.ts`.
- **Its buffers are declared in a module of their own with numbers that mean something else elsewhere:** group 1,
  binding 0 is `work` in the eye's kernels and `splats` in the light's. The declarations are spread over five
  modules (`storage.ts`, `kernels.ts`, `photons.ts`, `cache.ts`, `light.ts`), and the renderer writes the matching
  layouts by hand (`workLayout`, `lightLayout`).

The cache of light is the same in small. A third technique would be written into all of these places again.

### 3. `advance()` is the eye's path, the fog, the lamps and three techniques in one function

- 399 lines (`path.ts`, 16 to 414), 48 feature tests.
- The picking of a light (sky, a lamp of triangles, a light without a size) is written twice: for a point in fog
  (lines 88 to 124) and for a surface (307 to 387).
- State passes between functions through nine private variables (`storage.ts`: `sideAt`, `lampOwns`, `rayKey`, …).

This is the one finding inside the hot kernels. What is compiled sets both the bits and the time there, so it is the
last step and is kept only if the time holds.

### 4. The scene on the device is all or nothing

- `upload()` keys by the `Scene` object. A scene that differs in one instance's place is a new object: every buffer
  and every texture is made and written again (`uploadScene` has no other form).
- The instances' tree comes first in `nodes` and the tables come before the attributes in their buffer, so what
  changes most often sits in front of what never changes, and moves it.
- Every texture takes a layer as large as the largest. Measured here: eight textures of 1024² and one of 2048²
  (48 MiB of pixels) become 144 MiB. Sponza with its maps has 69 textures.
- `FEATURES` has no bit left (32 of 32), and three owners write into it: the scene, the camera (`FEATURE_LENS`) and
  the options (`FEATURE_CACHE`).

### 5. A scene is made ready on the caller's thread, and the cache of trees does not survive a worker

`upload()` calls `prepareScene` where it stands. Measured (Node 24, this machine, a scene of 262,144 + 20 × 2,048
triangles in 21 instances):

| What | Time |
|---|---|
| The first `prepareScene` (the trees are built) | 1,320 ms |
| Again with one instance moved, the same `Mesh` objects | 7 to 12 ms |
| Again with one material changed | 10 ms |
| Again with nothing changed, the meshes as a worker's message delivers them (`structuredClone`) | 1,470 ms |
| The same with nine textures, one instance moved | 19 to 20 ms |

- The trees are kept by the `Mesh` object (`geometry.ts`, line 31). A copy of the same mesh is a new mesh, and so is
  every mesh `extractScene` returns: its tables of what it has seen live for one call (`extract.ts`, line 598). The
  editor therefore pays the whole first row at every press of Render, and `render` at every command.
- The app answers with a limit, not a worker: `sandbox/view-3d.js` refuses a scene over 300,000 triangles
  (`TRACED_TRIANGLES`, line 349), since a page silent for 5 s is closed. `integration-plan.md` has "take a prepared
  scene, so the tree is built in the worker" as its first step; it was not done.

### 6. The options are three kinds in one object

`RenderOptions` holds what the picture is (size, samples, bounces), how it is worked out (`caustics`, `cache`) and
what only a comparison asks (`surface: 'mitsuba'`, `sampler: 'independent'`, `features: 'all'`).

- Both users pass the same constants: `rrStart: 3, seed: 1, frame: 0`.
- `frame` is never anything but 0, anywhere.
- No user in the app sets `caustics` or `cache`, or uses a `Schedule`, a checkpoint, `present()`, `guides()`,
  `create(canvas)` or `readImage`. The measuring scripts and the tests do, and reach past `index.ts` into about
  twenty modules.

### 7. Each user wrote the rest of a renderer, and the two differ

`sandbox/view-3d.js` (the shell's `render`) and `scripts/scene-editor/pathtracer.ts` (the editor's Render) each have
their own:

| What | `render` | The editor |
|---|---|---|
| Steps of samples | paced by the clock up to the line's timeout, at most doubling | +1 up to 16, then an eighth more |
| The sky | 512 texels wide, no sun in it; the sun is a directional light (`src/lib/sandbox/view-3d.on-use.ts`, line 135) | 2048 texels wide with the sun's disc in the picture (`src/features/scene-editor/three/environment.ts`, line 48) |
| A scene's own picture of the sky (HDR) | not read | used |
| The light from every side where the scene has no sky | `[0, 0, 0]` | `[1, 1, 1]` |
| Tone mapping | three.js on a quad with a float texture | a port of three.js's formulas (`src/lib/scene/tone.ts`, 105 lines) |
| The device | kept, the loss raced by hand | a new one for each render |
| Limits | a side of 2048 at most | a side of 4096, 65,536 samples, 64 bounces |

- The same scene file is lit differently by the two. The sky's code is shared already (`src/lib/scene/sky.ts`); the
  two call it with other arguments.
- The editor's file opens with "Untested on a GPU so far". In the app the editor is mounted without a renderer
  (`src/features/files/components/SceneEdit.on-use.tsx`), so its Render exists on the dev page only, and no test
  presses it.
- Neither has a denoiser: `guides()` and oidn-webgpu meet in the measuring page only. No change the scoreboard has
  buys as much quality for the time.

### 8. The measuring code repeats itself

`measure.ts` (1,860 lines) defines `mean` five times, keeps a long render in `out/ref` in five ways, has the loop of
time × relMSE twice, the Cycles job three times, the relMSE of a region twice, statistics over blocks in four ways,
and tables of same-bits variants in nine places. Three programs drive the page (`measure.ts`, `bench.ts`,
`trial/driver.mjs`). `trial/` keeps code no section calls: `driver.mjs`, the four empty `plan*.json`,
`src/worker.js`, `runMU`, `py/analyze.py`, `py/compensated.py`.

## The structure proposed

What changes is the device's side (`gpu/*.ts`), making ready, the options and the two users. The kernels' code
does not, until step 8.

| Part | Holds | Must not know |
|---|---|---|
| **Description** (`scene.ts`, `extract.ts`, glTF plug-ins) | what a scene and a camera are | trees, feature bits, the device |
| **Making ready** (`prepare.ts`, `geometry.ts`, `bvh.ts`, `layout.ts`) | trees, tables, links, the scene's feature bits; runs in a worker; a mesh's tree kept by the mesh's content | the device, three.js, the camera, the options |
| **The scene on the device** (`gpu/scene.ts`) | the buffers and textures, written in parts; a number that counts its changes | the camera, the options, any technique, the pool |
| **The shader's library** (`gpu/wgsl/` except `path.ts`, `kernels.ts`, `light.ts`, `photons.ts`, `cache.ts`) | the walk, surfaces, materials, lights, sky, media, random numbers, the camera | `Path`, `Work`, any kernel, any share, group 1 |
| **The eye's paths** (`gpu/eye.ts`, `wgsl/path.ts`, `wgsl/kernels.ts`) | the pool, its kernels, a step, the counters, the cut of the work | how a technique stores anything: it asks the technique's functions |
| **A technique** (`gpu/light.ts` + `wgsl/light.ts`, `wgsl/photons.ts`; `gpu/cache.ts` + `wgsl/cache.ts`) | its buffers, its passes, its choice, its piece of a checkpoint, how its part joins the image, its release | the other technique; how the pool is cut |
| **The still's driver** (`gpu/still.ts`) | the order of events for a sample, when a render starts anew, checkpoint, read, show | a technique's buffers or numbers; three.js |
| **The shot** (`shot.ts`) | what a user of the tracer does around it: steps of samples up to a count or a deadline, the lost device, the denoiser, exposure and tone mapping, 8-bit pixels or a canvas | kernels, features, the pool |
| **For measuring** (`measuring.ts`, a second entry) | `Schedule`, the comparing options, `features: 'all'`, checkpoints, the worker of the page | (only scripts and tests import it) |

### The interfaces

Names are the builder's to settle; the borders are the proposal.

```ts
// Making ready. In a worker or not: the same object, and what it returns can be transferred.
// It keeps the trees of the last scene's meshes by their content (a hash of their arrays), so a tree is built once
// whether its mesh arrives as the same object, as a copy, or from a new extraction.
interface Preparer {
  prepare(scene: Scene): Prepared;
}
interface Prepared {
  /** Absent: the meshes are the last scene's */
  meshes?: { nodes: ArrayBuffer; triangles: Float32Array; attributes: Float32Array };
  /** The instances' tree, and the tables of instances, materials and lights: small, always new */
  placed: { nodes: ArrayBuffer; tables: ArrayBuffer };
  /** Absent: the textures are the last scene's */
  textures?: Textures;
  features: number;
  links: Links;
}

// The scene on the device
interface DeviceScene {
  write(prepared: Prepared): void; // only the parts that are there
  readonly changes: number;        // a render begun at another number starts anew
  readonly features: number;
  destroy(): void;
}

// A technique: the light's kernel and the cache of light have these five, and the driver calls nothing else
interface Technique {
  /** Before the samples from `first` on: its passes, and its choice when its sample count is reached */
  before(first: number, count: number): Promise<'stay' | 'leave'>;
  /** After them (the cache takes in what the paths found) */
  after(reached: number): Promise<void>;
  /** Its part of the picture, for the one function that makes a picture of the sums; undefined: none */
  part(): { sums: GPUBuffer; unit: number } | undefined;
  save(): Promise<unknown>; // its piece of a checkpoint
  release(): void;
}

// The still's driver: what `Renderer` is for a user
interface Still {
  render(scene: DeviceScene, camera: Camera, picture: Picture): Promise<{ samples: number }>; // further, or anew
  read(): Promise<Float32Array>;
  show(canvas: GPUCanvasContext): void;
}
interface Picture { width: number; height: number; samples: number; bounces: number }

// What a user holds: the device with its kernels, one scene on it, the still's driver
interface Tracer { preparer: Preparer; scene: DeviceScene; still: Still; destroy(): void }

// The shot: the one call both users make
function renderShot(tracer: Tracer, shot: Shot, hooks?: Hooks):
  Promise<{ pixels: Uint8ClampedArray; samples: number; of: number } | { why: string }>;
/** until: when its time is over (the shell's line); shown: called with each step's picture ready */
interface Hooks { until?: number; shown?(samples: number): void; signal?: AbortSignal }
interface Shot { scene: Scene; camera: Camera; picture: Picture; look: Look; denoise: boolean }
interface Look { exposure: number; toneMapping: ToneMapping }
```

- **`Technique` is a shape two objects share, not a plug-in system.** The driver names its two techniques. The
  shape exists so that the driver's loop is five calls and a technique's insides are in its own two files.
- **The sums join the image in one function** that takes the eye's sums and each technique's `part()`. `read`,
  `show`, the judging and the leaving call it.
- **Bindings are stated once, in TypeScript:** for each kernel, its groups and what each binding is. The shader's
  declarations and the device's layouts are both made from that table, as the records' reads are made from
  `layout.ts` today.
- **The feature word is two:** `FEATURES` for what the scene has, a second for what the camera and the options add
  (lens, cache, and what comes). `COMPARING` stays the third.
- **In the buffers, what changes has a reserve:** the instances' tree keeps node 0 and room to grow before the
  meshes' trees, the tables room before the attributes. A moved instance is then one small write, and no shader
  reads anything at another place than today.
- **One tone mapping, in the shot:** the formulas of `tone.ts`. Whether they run in TypeScript or in the shader
  that shows is the builder's choice, by what the editor's progress needs.
- **Options:** `Picture` is what a user gives. How it is worked out (`caustics`, `cache`) has defaults and is set
  through the measuring entry, with `seed`, `rrStart`, the sampler and Mitsuba's surfaces. `frame` goes until a
  user of it exists.

### What goes, what comes

| | Lines |
|---|---|
| `measure.ts`: each helper once | −250 to −350 |
| `trial/`: `driver.mjs` (70), `src/worker.js` (16), `runMU` (about 90), `py/analyze.py` (90), `py/compensated.py` (19), the empty plans | about −290, once a run of each section confirms that none calls them |
| The users: one loop of samples, one handling of a lost device, one tone mapping (`view-3d.js`, `scripts/scene-editor/pathtracer.ts` from 59 lines to about 20, `tone.ts` or the quad) | about −150 |
| The library: `gpu/worker.ts`, `frame`, `readImage`, the picking of a light written once | about −100 |
| `gpu/renderer.ts` into `device`, `kernels`, `scene`, `eye`, `still` and the two techniques | 863 → about 900 |
| Making ready by content and in a worker; the scene written in parts | about +250 |
| The shot | about +150 |
| The denoiser around `guides()` (our side; the package and its weights are carried) | about +200 |
| A check of both users on a GPU | about +100 |

## The four known holes

1. **The sky under one kernel or three: closed**, as said above. Nothing to do.
2. **`caustic_large` moves with single bright dots** (0.98 to 3.9 times at 16 samples over six seeds).
   - What to do: replay. A pixel's sample is the same numbers at every run, so the one sample that made a dot can be
     run alone with each technique's contribution and share written out.
   - Why: it tells which of three causes it is (an eye's path that reaches the lamp through a link with a share near
     1 because the light's kernel could not have made it; a photon gathered at a small radius; the unit the integer
     sums count in), which the picture does not.
   - It is a tool of about 100 lines on the measuring side, not a change of structure. The technique's border makes
     "each technique's contribution" one call.
3. **The choice of the light's kernel is wrong in 2 of 14 scenes** (the corridor and the lit room: dropped where it
   would leave 1.08 and 1.22 times less error).
   - What to do: count the cost instead of assuming it. `LIGHT_COST = 3` is a constant; in those two scenes a sample
     with the kernel costs 2.4 and 2.7 times. The cache's choice already works from counted segments; the light's
     can count its own paths and the eye's segments at the same 8 samples.
   - Why: the four close calls (0.298, 0.345, 0.475, 0.516 around the threshold of 0.4) are within what the
     constant is off by.
   - Measured on the 14 scenes and the held-out ones as today; kept only if no right choice turns wrong.
4. **The editor's rendering was not checked on a GPU.**
   - What to do: step 0 below, before anything else, since every later step compares with its pictures.

## The light real-time version: this tracer under other settings?

Weighed as background; the steps below do not build it.

**What holds.**

- The engine is the same: the scene on the device, the walk, the materials, the lights, the random numbers, the
  kernels that follow a path.
- The raster renderer has nothing to share that would pull the other way (`src/lib/realtime`, read in its worktree):
  it is three.js with TSL, has no table of materials of its own, no ids in its G-buffer, a normal in view space, no
  velocity and no denoiser of its own. Its measuring already takes this tracer's picture as the reference.
- A first hit by rasterizing fits: drawn from the tracer's own `triangles` buffer, a pixel's triangle and instance
  are the tracer's numbers, and `surfaceAt` takes it from there.
- Others who built this in WebGPU came to the same shape, "one integrator, two schedulers" (notes on prior work
  gathered for this task; not in the repository).

**What "settings" leaves out.**

- **A second driver.** The still's driver adds samples to sums, in order, and reads counters back to cut the work. A
  frame wants a fixed list of passes with no read-back, the sample's number from the frame, and a frame's picture
  with what a filter needs (colour of the first surface, normal, depth, motion, roughness) instead of sums.
- **New passes.** Reservoirs for the lights, the last frame's picture brought to this one, a filter over space and
  time. All 8 storage buffers of a stage are taken in the eye's kernels, so these are passes of their own.
- **A scene that changes in milliseconds.** Section 5 above: today it is a new tree.
- About 1,500 new lines: an estimate from the size of the parts above.

**What it might cost a frame** (an estimate, not a measurement): by the scoreboard a pass of camera rays on Sponza
takes 6 to 7 ms on this machine, and a bounce's rays keep a group's threads about half as busy as the camera's. A
first hit by rasterizing, one bounce and a shadow ray at each end would then be 12 to 20 ms at 1280×720 and 3 to
5 ms at 640×360, before the filter. Another's ReSTIR path tracer in WebGPU reports 13.8 ms at 540p on Sponza on an
M5 Pro, with the first hit traced.

**The judgement.** Not a renderer of its own: the same engine under a second driver. What this refactor does for it
is what stills need anyway (the scene written in parts, a technique with a border, bindings stated once). What it
leaves for then: the sample's number from the frame, the outputs a filter needs, the passes themselves.

**Animation frame by frame** needs less: the scene written in parts, and a denoiser that does not flicker between
frames (to be looked at when it is built).

## Steps

Each leaves the tests, `render`, the editor's dev page and the measuring scripts working.

| # | Step | Touches | Kernels' code |
|---|---|---|---|
| 0 | **Both users checked on a GPU.** One scene through `render` and through the editor's Render, each beside the measuring page's picture of it; the pictures kept as what later steps compare with | a section in `measure.ts` | no |
| 1 | **Options apart.** `Picture`, defaults for the rest, the measuring entry; the users stop passing constants | `scene.ts`, `index.ts`, both users, the scripts' imports | no |
| 2 | **`renderer.ts` by lifetime:** device, kernels, scene, the eye's pool, the two techniques, the still's driver; the sums join the image in one function | `gpu/*.ts` | no |
| 3 | **Bindings stated once; the feature word in two** | `gpu/wgsl/` declarations, `prepare.ts` | declarations only |
| 4 | **Made ready by content, in a worker; written to the device in parts; the limit of 300,000 triangles replaced by what the device holds** | `prepare.ts`, `geometry.ts`, `gpu/scene.ts`, `view-3d.js` | no (reserves keep every read where it is) |
| 5 | **The shot.** One loop of samples, one lost device, one sky, one tone mapping; both users call it | `shot.ts`, `view-3d.js`, the editor's file | no |
| 6 | **The denoiser in the shot** | `shot.ts`, the carried files | no |
| 7 | **The light's choice from a counted cost; the replay of a sample** | `gpu/light.ts`, `measure.ts` | a counter |
| 8 | **`advance()` in named parts:** the picking of a light once, a technique's share asked through its functions | `wgsl/path.ts` | yes |
| 9 | **The measuring code:** helpers once, one driver of the page, what no section calls removed | `scripts/pathtracer` | no |

- Steps 1 to 3 are the structure. Steps 4 to 6 are what a user of the app sees. Step 9 depends on none and can go
  at any time.
- Step 5 changes `render`'s pictures (the sun's disc, a scene's own sky), so it is shown to the owner first.
- Step 8 is kept only if it holds the time.

## What proves a step, and how speed is held

- **Same bits as before is not asked.** Where it holds it is the cheapest proof: `bench.ts` already compares each
  scene's hash with the one kept in `out/bench.json`. Steps 1, 2, 4, 5 and 9 change no shader, so the hashes are
  expected to hold.
- **Where a hash moves** (steps 3, 7, 8), the bar is the one the scoreboard used for `COMPARING`: no pixel off by
  over 1e-2 of its value, the means by under 1e-6. That is a picture nobody can tell apart.
- **Speed:** `bench.ts`, sixteen scenes in one page, five runs, before and after. A step is kept when the geometric
  mean is within 1% and no scene is slower by more than 3% (two takes of one build differ by −1.2% to +2.8%).
- **The same bits within one program stay a rule** (`README.md`): however the work is cut, and nothing timed
  chooses a method. The choices and the replay rest on it.
- The tests, the typecheck and the lints as always. No new proof machinery.

## Risks

- **Nothing here ran on a GPU.** Every statement about the proposal's time and bits is from reading. Steps 0 and 2
  are where it is first seen.
- **The compiler.** A change of what is compiled can move one scene's time with no code of its own changed (the
  scoreboard has −4.4% in one scene from a feature it does not use). Steps 3 and 8 can lose to this, and are then
  not kept in that form.
- **The worker in the sandbox page.** `integration-plan.md` found that a worker of the sandbox has no WebGPU in
  Chromium. Making ready needs none, but that the carried file loads in such a worker under the page's rules is to
  be shown by `sandbox-probe/probe.ts` at step 4.
- **Others' work in the same files** (at the time of writing, not committed): one worktree shortens
  `pathtracer.test.ts` from 1,382 to 968 lines and touches `test-scenes.ts`; another changes `sandbox/view-3d.js`
  and `src/lib/sandbox/view-3d.on-use.ts`. Steps 1 and 5 wait for them.
- **The denoiser's weights:** their size beside `scripts/sizes.json`, their licence, and the memory they need on a
  device are not checked here.
- **A key by content can be wrong where two meshes hash alike.** With two 32-bit hashes and the sizes compared the
  chance is negligible for the meshes of one scene; a full comparison on a hit is cheap if wanted.

## Ideas for speed and accuracy

A list apart from the refactor. None is measured; each says what it might bring and what would show it.

| Idea | What it might bring | What shows it |
|---|---|---|
| **The light's paths on a pool, with small kernels** as the eye's | the light's kernel is about a third to a half of a sample where it works, and over half of that is a group's threads waiting (4.1 to 7.5 ms with all 64 on one path): 10% to 25% of a sample in scenes with caustics | `bench.ts` on the caustic scenes; time × relMSE on the 14 scenes of the choice |
| **Paths put in order before the walk** (by what they will hit or where they go; "Not tried") | up to half the time is threads of a group waiting for the others: 10% to 30% in deep scenes, nothing in shallow ones | `bench.ts`; the count of nodes visited beside the time |
| **Samples where the picture is not yet still** (blocks that have settled stop; from counted spread, so two runs agree) | 1.5 to 3 times less time for pictures with large even parts | time to a given relMSE against the long references |
| **Counts kept on the device, the passes dispatched indirectly** | the wait for a read-back after every batch of lists; needed by a driver for frames in any case | ms a sample with the read-back against a fixed number of passes |
| **Textures by class of size** (an array for each of a few sizes) | the textures' memory from their count times the largest to about what their pixels take (a third in the case measured above); larger scenes fit | the textures' bytes on Sponza with its maps; `bench.ts` for what the extra choice costs a read |
| **What stands still as one mesh, what moves as instances** | a moved object without a new tree and without the 3 times of instances everywhere | Sponza with one object moved: ms a sample and ms to make ready |
| **A tree over the lamps** ("Not tried") | scenes with many lamps: less error at the same time; nothing with few | a scene of 100 lamps and more, error at equal time |
| **Large pictures in tiles** | caustics at 3840×2160, refused today (sums of 265 MB over a buffer's 128 MiB); memory bounded for any size | that picture renders; its time beside four of 1920×1080 |
| **The replay of a sample** (hole 2) | the cause of `caustic_large`'s dots; the same tool for any later firefly | the spread over six seeds at 16 samples, 0.98 to 3.9 times today |
| **The light's choice from a counted cost** (hole 3) | 14 of 14 choices right where 12 are | the 14 scenes and the held-out ones |
| **Probes for what none covers** (fog and scattering, photons, the cache, textures, shading) | a wrong formula found by a function's test, not by a whole picture against Cycles | the count of functions probed; one planted error in each found |

Path guiding is left out: it is large, and nothing measured says where the eye's paths lose to it.

## The owner's decisions

1. **The smaller refactor, not a rewrite.** Three quarters of the code stay as they are.
2. **The real-time version as a second driver of this engine.** With it: whether `src/lib/realtime` may use the
   shared shaders. Today the lint rule `pathtracer-is-carried` forbids any import of the path tracer; the shared
   part would become a part of its own, or the rule changes.
3. **A denoiser in the product**, with its weights carried (size and licence to be checked first).
4. **One light for a shot in `render` and in the editor.** `render`'s pictures change (the sun's disc, a scene's own
   sky).
5. **The editor's Render in the app.** Today it is on the dev page only.
6. **The limit of 300,000 triangles** replaced by what the device's memory holds.
7. **The measuring options out of `RenderOptions`**, into an entry only scripts and tests import. A rule for
   `scripts/lint/deps.mjs` if wanted.
8. **Which ideas of the list are worth a measurement**, and in what order.

## How this was made

- Read in full: `gpu/renderer.ts`, `gpu/light.ts`, `gpu/cache.ts`, `gpu/scene.ts`, `prepare.ts`, `scene.ts`,
  `layout.ts`, `gpu/wgsl/kernels.ts`, `storage.ts`, `path.ts`, `index.ts`; the heads and function lists of the rest;
  `README.md`, `integration-plan.md`, the scoreboard's sections on speed, denoising, the cache, caustics, memory,
  the same bits, the pool, "Tried and not kept" and "Not tried"; `docs/principles.md`, `docs/scene-editor.md`.
- Read by three helpers: every user of the path tracer in the app, the measuring code, the raster renderer's stage 2
  in its worktree. What this document cites of them with a file, a line or a number of the code was checked there;
  the repetitions counted in `measure.ts` and the list of what `trial/` no longer needs are theirs.
- Counted with `grep` and `wc`: the lines, the feature tests, the places a share is read, the bindings.
- Measured on the CPU (Node 24): `prepareScene` on a made-up scene (a sheet of 262,144 triangles, twenty instances
  of a sheet of 2,048, nine textures), first and again after one change, and with the meshes copied by
  `structuredClone`; a key over the positions and indices of 262,144 triangles (two 32-bit hashes): about 9 ms.
- Not done: any run on a GPU, any test run, any change of source.
- Read for the real-time section: notes on others' WebGPU work gathered for this task (not in the repository), and
  a public draft specification of a WebGPU path tracer with a reference and a real-time mode. Ideas only; no code
  taken.
