# Path tracer research

A GPU path tracer of our own (WebGPU, WGSL compute) in `src/lib/pathtracer/`, built as research and measured against
two off-the-shelf renderers. Nothing here is part of the app.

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
