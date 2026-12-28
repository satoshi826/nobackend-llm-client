# nobackend-llm-client

## Before you change anything

- Read [docs/principles.md](docs/principles.md) (what the app is, security, data, code structure).
- For any UI change, also read [docs/design-system.md](docs/design-system.md) and follow its rules.
- For any UI text, follow [docs/writing.md](docs/writing.md).

## Commands

- `npm test`, `npm run typecheck`, `npm run lint` (oxlint, `.oxlintrc.json`), `npm run lint:deps` — all must pass. While working, `npm run test:changed` runs only the tests a change since main reaches.
- `npm run dev` (http://localhost:5173); `npm run mock` plus the `VITE_*_BASE_URL` variables in [docs/development.md](docs/development.md) to run without real providers.
- `npm run perf` compares the UI performance of two versions ([scripts/perf/README.md](scripts/perf/README.md)).
- `npm run e2e` runs the end-to-end flows on the production build with the mock provider, with no CSP violation or console error allowed (`scripts/e2e/`; `-- --changed` while working, for the flows a change since main needs; `-- --flows chat,backup` for some; `-- --browser webkit` for Safari's engine). It also compares what everyone downloads with `scripts/sizes.json`; `npm run sizes -- --write` records new numbers. A new flow, or one that loads other code, is recorded in `scripts/e2e/flows.json` with `-- --record --flows <name>`.
- `npm run bpy-diff` compares bpy scripts' glTF output with Blender 5.3's (needs Blender; [docs/bpy.md](docs/bpy.md)).
- `npm run shell-diff` compares the shell (`src/lib/shell`) with bash and GNU coreutils in a pinned container (needs Docker).

## Docs

- Docs state the current rules and facts only. They do not describe the implementation (the code, types and tests are the reference) and do not record history (git has it: write the why in commit messages and PRs).
- When a rule changes, update the doc in the same commit. Adding or changing a rule needs the owner's OK: propose it first.
- When a problem slips through, name the principle or rule it broke; if none covers it, propose one, and check the rest of the app against it.
- A feature's own rules live in its doc (docs/<feature>.md); principles.md holds only what applies across the app.
- Token values live in `src/tokens.css` only; docs/design-system.md says what each token is for.

## Commits

- Commit messages are in English. Line 1 says what changed in a way that shows why; the body holds intent and background the diff cannot show.
- A visible UI change is shown to the owner (the dev server or a screenshot) before it is committed; tweaks asked for along the way go into that one commit.
