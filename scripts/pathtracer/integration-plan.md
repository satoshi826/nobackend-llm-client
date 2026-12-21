# Path tracer: plan for putting it in the app

A plan for the owner to approve. No app code has changed. Everything marked **Proposal** is a rule or a
security statement that needs the owner's OK before it is written into `docs/`.

## 1. What the probe found

`scripts/pathtracer/sandbox-probe/probe.ts`, on the production build (`npx vite build`) served with its real
headers (`scripts/serve-with-headers.mjs`, as `npm run e2e` serves it), M2 Max. The sandbox page is framed as the
app frames it (`sandbox="allow-scripts allow-forms"`, the connect message, a private port) inside the app's own
page, and runs the render through its `eval` job. Render: Cornell box, 640×360, 64 samples.

| Where | Chromium: main thread | Chromium: worker from a blob | WebKit (Playwright): main | WebKit: worker |
|---|---|---|---|---|
| Top level (the sandbox page opened directly) | works, 340–350 ms | works, 340–350 ms | works, 773 ms | works, 761 ms |
| `/sandbox/` (network none) | works, 345–355 ms | **no `navigator.gpu`** | works, 821 ms | works, 770 ms |
| `/sandbox/allowlist/` | works, 337–357 ms | **no `navigator.gpu`** | works, 810 ms | works, 775 ms |
| `/sandbox/web/` | works, 340–348 ms | **no `navigator.gpu`** | works, 764 ms | works, 766 ms |

(Chromium times are the second and third render; the first, which compiles the shader, takes 910–970 ms
everywhere. WebKit was rendered once, so its times include compiling.)

- **The same bits.** Every render that ran in one engine gave the same image, bit for bit, inside the sandbox and
  outside, main thread and worker (hash `08cb4276` in Chromium, `27dca7ed` in WebKit: the two engines compile the
  shader differently, as expected).
- **Chromium has no WebGPU in a sandbox worker.** A worker started from a blob by a page with no origin is not a
  secure context there (`isSecureContext` false, origin `null`), and WebGPU exists only in secure contexts. The
  sandbox page's own main thread is a secure context and has it. This is how `node` and `python3` run, so a render
  asked for from `node` must be drawn by the sandbox page, not by the worker (§2).
- **Nothing in the headers blocks it.** `Permissions-Policy` names only camera, microphone, geolocation, payment
  and usb. The sandbox's CSP allows what the renderer needs (it fetches nothing; a worker from `blob:`). No console
  error or CSP violation but the existing "unrecognized directive `webrtc`".
- **No cost for being in the sandbox.** Render time is the same as at the top level (within 3%).
- **Handing the result to the app.** A 1280×720 image of four floats a pixel (14.7 MB), transferred over a
  `MessagePort` from the sandbox to the app: 4–10 ms in Chromium (median of 5, two runs; an empty message takes under 0.1 ms),
  under 1 ms in WebKit.
- **A hidden frame does not slow it.** In the frame code runs in (0×0, `visibility:hidden`) and in the frame
  `preview_page` and `preview_3d` draw in (`opacity:0` behind the app) the render takes the same time. Chromium
  gives the 0×0 frame no animation frames at all (0 in a second, against 61), but the renderer waits only for the
  GPU, never for a timer or a frame.
- **Not measured: a tab in the background.** Playwright keeps every tab "visible", headless or in a window, so the
  browser's throttling of a hidden tab did not happen. The renderer uses no timers, so it should not matter; to be
  checked by hand once it is in the app.
- **Whose thread it blocks.** In Chromium the sandbox frame runs in a process of its own: while its main thread was
  busy for 400 ms, a timer of the app waited 6 ms at most. In WebKit it shares the app's thread: the app's timer
  waited the whole 400 ms. So the work that is not the GPU's (building the scene's tree) belongs in a worker.

## 2. How a model calls it

The memory rule "borrow familiar interfaces" and principles §5 ("a new capability takes the cheapest place that can
carry it") both point away from a new tool. Three options:

| | A. A library to import | B. A shell command | C. A style of `preview_3d` |
|---|---|---|---|
| What the model writes | three.js code: a scene, lights, a camera, then `await renderer.render(scene, camera)` | `pathtrace model.glb -o render.png --samples 256` | `preview_3d` with `style: "pathtraced"` |
| What it already knows | three.js, fully. Only the renderer's few calls are new | Nothing: no such command exists elsewhere, so every flag is ours | The tool it already has |
| What a scene can hold | Everything three.js can say: any light, any material, any camera, an environment | Only what a glTF file holds (no area light, no environment); the rest becomes flags | One model, the tool's own lights and views |
| Where it works | A page and `node`, the same | The shell | The tool |
| What comes back | A PNG the code saves in the working folder | A PNG in the working folder | An image the model sees; no file |
| Cost for every request | One line where the carried libraries are named | Nothing until `--help` | A few words in a tool that waits to be loaded |

**Recommendation: A, and nothing else at first.** The scene is three.js code, the format models know best and the
only one of the three that can say everything the renderer draws; a page and `node` get the same renderer, as the
rule for carried libraries asks; and the app's port to the sandbox carries nothing new (below). C is a small layer
on A and can follow if AX shows models want to look without saving. B would be a command only we have, which is the
"looks like a tool but nobody knows it" case the memory rule warns of.

**The interface (working names, to settle with AX).** Under a name of the app's own, as principles §2 asks for what
the app adds; not three-gpu-pathtracer's names, since a near-copy of an API a model knows misleads it.

```js
import * as THREE from 'three';
import { PathTracer } from 'nbl/pathtracer'; // working name
const renderer = new PathTracer({ width: 1280, height: 720, samples: 256 });
renderer.toneMapping = THREE.ACESFilmicToneMapping; // the same properties as WebGLRenderer
await renderer.render(scene, camera); // resolves when done or stopped; .samples says how far it got
fs.writeFileSync('render.png', await renderer.png());
```

- **The result** is a PNG the code writes in the working folder: a file like any other, shown in the Files tab, and
  seen by the model with `read_file`. `renderer.pixels()` gives the floats for code that wants them. In a page,
  `renderer.domElement` is a canvas that shows the image as it gathers.
- **In `node`** (a worker, where Chromium has no WebGPU) the library builds the scene's data in the worker and asks
  the sandbox page to draw it: one new message between a worker and the sandbox page that started it, both inside
  the sandbox. One path in every browser, so WebKit is drawn the same way.
- **How long it takes.** `node`'s line stops after 60 seconds (docs/security.md §3.4). Cornell at 640×360 and 64
  samples takes 0.35 s here, so 1280×720 at 1,024 samples about 22 s; a heavy scene takes several times that, and
  a slower GPU more. The renderer therefore takes a time budget (50 s by default in `node`), stops there, and
  `render()` resolves with what it has: the image is complete at fewer samples, never half-drawn, and the code
  prints "stopped at 312 of 1024 samples". No rule changes. A longer limit for renders would be a rule change and
  is not proposed now.
- **Progress** is a line on stderr every few seconds (`pathtracer: 128/256 samples, 9 s`), in the command's
  output. Whether the card shows it while it runs depends on what the shell's card shows today (to check).
- **Stopping.** The user's stop ends the worker as it does now; the sandbox page stops drawing for a worker that is
  gone and frees the device.
- **No WebGPU.** The import works; `render()` rejects with an error that says so and names the next step
  ("WebGPU is not available in this browser: draw with THREE.WebGLRenderer in a page instead"), as principles §5
  asks of a failure. A lost device is reported the same way.
- **How a model learns of it.** One line where `node` names the carried libraries, and a short built-in skill with
  one worked example, loaded on demand. AX decides whether the skill is needed.

## 3. Loading on use

- The renderer is built as one of the app's own files (`lib/pathtracer-<hash>.js`, as `lib/view-3d-<hash>.js` and
  `lib/gltf-transform-<hash>.js` are, `scripts/carried.ts`): 85 KB, 28 KB gzipped. It imports nothing; it reads a
  three.js scene by its shape.
- Fetched from the app's files the first time something imports it, never before, and it works with the sandbox's
  network off. Settings → Running code lists it with three.js (it is of no use without it), kept and removed there.
- `scripts/sizes.json` does not move for the renderer: carried files are not in the Service Worker's install list
  and not in the first screen's JS. The sandbox pages grow by the worker-to-page message (well under the 1 KB
  margin, counted three times: one for each page); if it passes the margin the commit records it.

## 4. Colour, so the picture matches three.js's own

- The renderer gives linear light. `png()` applies what `WebGLRenderer` applies, read from the same properties
  with the same defaults: `toneMapping` (None, Linear, Reinhard, Cineon, ACESFilmic, AgX, Neutral),
  `toneMappingExposure`, then the sRGB curve (`outputColorSpace`), 8 bits.
- The operators are three.js's own numbers, written in TypeScript. *Check:* a unit test compares each with values
  read back from `WebGLRenderer` drawing flat patches (within 1/255), kept as a fixture so `npm test` needs no GPU.
- Lights in three.js's physical units and the materials are read by `extractScene` already. Not yet read from
  the scene, and part of step 1: `scene.background` and `scene.environment` (a colour or an equirectangular
  texture) with their intensities and rotation; today the harness passes the environment in beside the scene.
  What the renderer does not draw is refused by name (a texture on the second set of uvs), never drawn wrong.
- What stays different by nature: a path tracer shows light that bounces and shadows from every light, so a scene
  lit for `WebGLRenderer` looks different. That is the point of it, and the skill says so in one line.

## 5. Docs, e2e, AX

- **Proposal, docs/security.md §3.4** ("Libraries the app carries"): add that the app's own renderer is handed
  over the same way as its 3D viewer, and that a render asked for by `node` is drawn by the sandbox page for its
  worker, with WebGPU; the app takes nothing new from the sandbox (the image comes back as a file the line wrote).
- **Proposal, docs/security.md §3.4 or §4**: say what is already true and not written: code in the sandbox can use
  the device's GPU (WebGL, WebGPU), so it can read what the GPU is and keep it busy until its time limit.
- **docs/principles.md**: §2's rule for carried libraries already covers it ("what the app adds (its renderers…)
  goes under names of its own"). No new rule.
- **Proposal, a rule for the renderer's long checks** (principles §7): a change under `src/lib/pathtracer` runs
  `scripts/pathtracer/measure.ts` (same bits, accuracy) and commits the scoreboard's diff, as a speed change runs
  `npm run perf`.
- **e2e flow `pathtrace`**: the mock model runs a `node` line that renders a small scene and saves a PNG. Checks:
  the file is a PNG of the asked size and is not one flat colour; no CSP violation or console error. Where the
  browser has no WebGPU (CI's Linux runners may not) the flow checks the error text instead, and says which leg it
  ran. Bits are not compared in e2e: they differ by engine and GPU.
- **AX scenarios** (`scripts/ax/scenarios.ts`): (1) a folder with a `.glb`: "render this as a photo"; (2) from
  nothing: "a glass ball on a checkered floor, rendered"; (3) the same with WebGPU missing; (4) a page that shows
  the render gathering. Graded on: the first call is right, the file is saved and looked at, no API of another
  library is invented.

## 6. What of scripts/pathtracer stays

| Stays in the repo | Stays out (as now: not committed) |
|---|---|
| `src/lib/pathtracer/` with its 32 unit tests (19 s of test time in one file; `npm test` as a whole is unchanged at about 24 s) | Mitsuba and its Python environment |
| `scripts/pathtracer/`: `measure.ts`, `probe.ts`, `cpu.ts`, `scenes.ts`, `common.ts`, `scoreboard.md`, `README.md`, `sandbox-probe/` | Reference images and every output (`out/`) |
| `trial/src`, `trial/driver.mjs`, `trial/py` (the scenes and how the references are made) | three-gpu-pathtracer, MuTracer and the trial's own `node_modules` (its `package.json` is apart from the app's, so the app's lockfile never sees them) |
| | Downloaded scenes (Sponza) |

58 files, 0.8 MB. The long checks stay scripts run by hand on a machine with a GPU (`measure.ts`: about 40
minutes, or one section), never part of `npm test` or CI. If the unit tests' 19 s starts to slow `npm test`, the
slow ones (the CPU reference's renders) move to `measure.ts`.

## 7. Order of work

| Step | What | Size |
|---|---|---|
| 1 | Renderer: take a prepared scene (so the tree is built in the worker), a time budget, a stop, a report of a lost device; read the scene's background and environment | medium |
| 2 | Colour: tone mapping and sRGB, PNG; the fixture test | small |
| 3 | The library file (`PathTracer`), built and listed by `scripts/carried.ts`; in a page first (main thread) | medium |
| 4 | `node`: the worker-to-page message in `sandbox/sandbox.html` and `sandbox/node.js`; stop and time limit | medium |
| 5 | Settings → Running code row, licenses, `scripts/sizes.json` checked | small |
| 6 | The line or skill that tells a model; `scripts/ax/view/` diff with its tokens | small |
| 7 | e2e flow `pathtrace` on Chromium and WebKit; the background-tab check by hand | small |
| 8 | AX scenarios, run, and what they change in the interface | medium |
| 9 | Docs (the proposals above, once approved) | small |

Steps 1–2 touch only `src/lib/pathtracer`. The first change to the app is step 3. Shown to the owner before it is
committed: the Settings row (step 5), and a render made by a model in a chat (step 6 on).

## Open questions for the owner

- Option A alone at first (recommended), or also the `preview_3d` style (C)?
- The two security statements in §5, and the rule for the long checks.
- The name the library is imported by.
