# Path tracer research

A GPU path tracer of our own (WebGPU, WGSL compute) in `src/lib/pathtracer/`, built as research and measured against
two off-the-shelf renderers for the browser (three-gpu-pathtracer, TGP, and MuTracer, MU), Mitsuba 3 and Blender's
Cycles. The app carries the renderer as a file of its own (`scripts/carried.ts`), with which the shell's `render`
draws a scene's shot (`sandbox/view-3d.js`); the rest here is no part of the app.

## Measuring ours

| Path | What it is |
|---|---|
| `scoreboard.md` | How ours stands, topic by topic (accuracy, speed, error at a given time beside TGP and MU, denoising, the cache of light, caustics, each material and light feature, memory, the same bits, other engines, the pool of paths), and one table "Tried and not kept" of what was measured and dropped. Written by hand from `out/measure.json` and `out/bench.json`; a number that changes is changed there, an idea that is dropped gets a row |
| `measure.ts` | Every check in a real browser on this machine's GPU, section by section, into `out/measure.json`: the shader against TypeScript (`probe`), the same bits however the work is cut up (`determinism`), accuracy against Mitsuba and the CPU reference (`accuracy`), time and error beside TGP (`speed`, `error`, `sponza`, `efficiency`, `heldOut`, `materials`, `lights`), Khronos' sample models and our scenes against Cycles (`khronos`, `khronosCycles`, `cycles`, `media`), the cache of light (`cache`), the pool of paths (`schedule`), the denoiser (`denoise`), caustics and dispersion (`caustics`, `caustics2`, `dispersion`), where a render chooses whether the light's kernel stays (`chosen`), default limits, WebKit, Chromium without a GPU (`limits`, `webkit`, `software`) |
| `bench.ts` | The speed work's inner loop: sixteen scenes in one page that stays open, ms a sample beside the numbers kept in `out/bench.json` (`--keep` writes them; `--cache` and `--cache=auto` for the cache of light), and whether the bits are the same |
| `assets.ts` | Fetches Khronos' glTF sample models (kept out of git) for `measure.ts khronos`, `khronosCycles` and `dispersion` |
| `cycles.py` | Renders a glTF file with Blender's Cycles as a reference (`measure.ts cycles` writes the files and calls it; needs Blender 5.3.0 in `~/Applications`, or its path in `BLENDER`) |
| `cpu.ts`, `cpu-worker.ts` | Renders the test scenes with the CPU reference on every core (`out/cpu/`), for `measure.ts` to compare |
| `probe.ts` | Calls the shader's functions one by one and compares them with TypeScript's |
| `sandbox-probe/probe.ts` | Whether WebGPU and the renderer work in the app's sandbox pages, on a production build (`npx vite build` first): the bits and the times against the top level, main thread and worker |
| `integration-plan.md` | The plan for putting the renderer in the app, with what that probe found |
| `refactor.md` | The borders between the renderer's parts, and what its refactor left to do: steps, ideas for speed, the owner's open decisions |
| `scenes.ts`, `common.ts` | The test scenes by name; reading the references and the statistics |
| `trial/src/material-scenes.js` | Scenes for the layered materials and the lights, as three.js scenes, so TGP draws them too (`measure.ts materials`, `lights`), the scenes with caustics (`measure.ts caustics`, `caustics2`, `chosen`), and the scene editor's frosted glass and jade presets under a sky, a small lamp and a sun (`preset_…`, in `caustics2` too) |
| `trial/src/held-out.js` | Scenes that are measured and never used to choose a change (three by `measure.ts heldOut`; a desk, a corridor and a bath by `chosen`, with a lit room that was held out until the choice's rule was changed on it): no change is made, kept or dropped because of a number from them |

`node --no-warnings=ExperimentalWarning scripts/pathtracer/cpu.ts --seeds 1`, then the same with `measure.ts` for
every section, or `measure.ts speed cache` for some; the header of `measure.ts` lists the sections and what each
needs. `bench.ts --keep` in the same way for the time of a sample. They need `trial/` set up as below.

## On WebGL2

`src/lib/pathtracer/gl/` draws the same prepared scene with fragment shaders, for a browser without WebGPU. Its live
picture is called as the WebGPU one is (`gl/index.ts`: a frame per scene and camera, `finished` for a still), so what
shows it chooses a renderer and nothing else. Its
shader is the WebGPU one's modules in GLSL, function for function (`gl/glsl/`, beside `gpu/wgsl/`): a change to one is
made to the other, and `check.ts beside` holds the two pictures together. It leaves out the paths from the lights
(what mirrors and glass throw is found by the eye's paths alone), the colours glass bends apart, and the cache of
light; a scene that asks for those is drawn without them. In their place a live picture and a still let the light of a sun, a
point or a spot light go straight on through clear things to the surfaces behind (`GlOptions.clear`): a lighter shadow
in their colour, not the pattern they throw, and nothing for what a mirror or water reflects.

The app takes its stills of a scene with it where the browser has no WebGPU (`webgl2.ts`, a carried file of its own
beside the WebGPU one's; `gl/shot.ts`): the live picture's filter takes the noise out, so a picture whose time allows
fewer than `LEAST` samples is left to three.js (`TooSlow`), as is every picture in a browser that draws WebGL2 without
a GPU, and one the device cannot hold (`TooLarge`).

A draw takes every pixel's path one segment further, and a pixel whose path has ended starts its next sample in the
same draw: a pixel with short paths has more samples than one with long paths, unless the picture is given a count of
samples (as the checks do, for the same bits as the other renderers). A draw that takes each path whole
(`GlRenderer.whole`, the page's `?whole`, `speed`'s `gl-whole`) is what a device without six targets of integers gets,
and what the other is timed against: the GPUs measured run neighbouring pixels in step, so there every pixel waits for
the longest path near it.

The scene and the picture's targets take no more than an eighth of the device's memory, as far as the browser tells it
(`GlRenderer.memory`, the page's `?memory=` in MB): a scene that takes more has its textures' sides halved until it
fits, and one that still does not fit, or a picture too large for the rest, is refused with `TooLarge` before anything
is sent to the device. The page then draws the scene with three.js's own renderer and says why. The page's size
"device" is the size the picture is shown at on the screen, with at most 640 × 360 pixels where a finger points.

| Path | What it is |
|---|---|
| `webgl2/serve.ts` | Serves `webgl2/index.html` on this machine, the page that tries it by hand: a scene turned by dragging, WebGL2 beside WebGPU with the same view, and a table of what each takes. `--showcase=folder` offers the showcase scenes beside the test scenes. |
| `webgl2/build.ts` | Builds that page into a folder of its own and, with `--serve`, serves that folder and nothing else to a phone on the same network. The page says what the phone gives: float targets, the time to build the shaders, a frame's and a sample's time, contexts lost. |
| `webgl2/check.ts` | In a real browser on this machine's GPU: a few small pictures that fail the run when they are off (`quick`, which `npm run pathtracer:webgl2` runs in seconds; run it after a change to `gl/` or to a shader module of either renderer, since no test in vitest draws with WebGL2), its picture against the CPU reference's with the same random numbers (`against`), beside the WebGPU renderer's without what this one leaves out (`beside`, for the scenes the CPU reference does not draw), the time a sample takes beside the WebGPU renderer's (`speed`), a live picture that turns and then stands beside the WebGPU one (`settle`), the context lost and given back (`lose`), pictures to look at (`shots`) |

## The same bits

- One scene, one camera and one set of options give the same image bit for bit on one device and browser,
  however the work is cut up (the size of the pool of paths, slices, the time budget, checkpoints).
- Nothing measured while rendering (time, the GPU's speed) chooses between programs or settings that give
  different bits.

## What an image may change

- The mean over the whole image, and over a region where the change moves light, may differ from the exact image's by
  about 0.7% at most, and only where that buys speed.
- Caustics seen through glass or water or in a mirror (light the kernels without bias cannot find: from the camera
  through links to a rough surface, on over rough surfaces, and from one of them through links to a lamp) may be
  blurred within the radius the light is gathered in, and, where both the eye's path and the light carry one
  wavelength, across the wavelengths within a span that shrinks with the radius:
  - The radius shrinks as samples go on, and the limit is the exact image.
  - The mean over the whole image and over the caustic's region stays within 0.7% of the exact image's at 16, 64
    and 256 samples.
  - The block of 16 × 16 pixels that is off most at the edge of a surface the caustic falls on is reported, not
    bound.
- In fog, a small lamp or the sun's disc may count as wider than it is and as much dimmer, with the same light in
  all, to a path that the fog has scattered and that the light's kernel has no share of:
  - Such a path met a mirror or clear glass as its first surface from the camera, or passed a face with one side,
    before the fog scattered it; or it passed a face with one side straight after the fog scattered it.
  - The lamp counts so wherever the path leaves a mirror or clear glass after that: straight from the fog, or after
    the rough surfaces it has met since.
  - A lamp or disc smaller than half of all directions divided by the samples the pixel has had (2π / n steradians
    at its n-th sample) counts as that wide. The added width shrinks as samples go on, and the limit is the exact
    image.

## Long references

- A long reference (the exact image a render is held against) is rendered by the eye's paths alone, with the
  light's kernel, the gather and the cache of light off, wherever the eye's paths converge.
- Where they cannot (a light without a size, or one as small as the sun's disc, seen through links), it is one of
  these, and is named as such:
  - the same, of a stand-in the eye's paths converge on: the scene with a small disc or ball of the same power in
    the light's place, or with a wider sun;
  - the full renderer without the cache of light at very many samples.

## On a phone

`trial/phone.html` draws a scene with our renderer sample after sample and shows a report to copy (the device, its
limits, the time for a sample, errors). WebGPU needs a secure page, so the phone cannot use plain http:

1. In `trial/`: `mkdir -p local && openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=pathtracer" -keyout local/phone-key.pem -out local/phone-cert.pem`
2. `PT_PHONE=1 npx vite` (it then listens on every address of this machine, and serves `scripts/pathtracer` and
   `src/lib/pathtracer` to whoever is on the same network: stop it when done)
3. On the phone, on the same network: `https://<this machine's address>:5199/phone.html`, and accept the warning
   about the certificate.

## trial/

The harness of the trial that measured three-gpu-pathtracer 0.0.31 (TGP) and MuTracer 0.4.0 (MU). Their numbers are the
bar for our renderer (`scoreboard.md`).

| Path | What it is |
|---|---|
| `py/gen.py` | The test scenes (Cornell box, furnace with a diffuse and a metal sphere, a lit rough conductor): writes them as JSON for the browser (`public/scenes/`) and renders the Mitsuba 3 references (`out/mitsuba/`, 256×256, linear RGB float32) |
| `py/refs.sh` | Renders every reference (64, 4,096 and 16,384 samples) |
| `py/compensated.py` | The rough conductor reference with the energy lost between microfacets put back (lit ÷ furnace) |
| `py/analyze.py` | Compares the browser's renders with the references (relMSE, HDR-FLIP, means) and checks bit identity between runs |
| `src/runner.js` | Runs one renderer on one scene, in the page or in a worker; counts GPU memory; `forceDefaultLimits` makes the adapter look like a device with the spec's default limits |
| `driver.mjs`, `plan*.json` | Playwright runs the plans (Chromium or WebKit) against `vite` on port 5199 |
| `out/chromium/results.jsonl`, `out/webkit/results.jsonl` | Timings and memory of every run of the trial |

To run it again, in `trial/`: `npm ci`, `python3 -m venv venv && venv/bin/pip install -r py/requirements.txt`,
`venv/bin/python py/gen.py scenes`, `sh py/refs.sh`, `venv/bin/python py/compensated.py`, `npx vite`, then
`node driver.mjs chromium planA.json` and `venv/bin/python py/analyze.py chromium`.

Git keeps the scripts only. What they write (`out/mitsuba/`, `out/png/`, `out/obj/`, `public/`, the renders as
float32) and `trial/local/` are ignored. `trial/local/`, where it exists, holds the trial's own references and images
and the notes the work started from (research reports, their review and the trial's summary, in Japanese).
