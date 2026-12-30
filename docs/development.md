# Development

How to run, test and measure the app while you work on it. The rules a change must keep are in [principles.md](principles.md), [design-system.md](design-system.md) (UI) and [writing.md](writing.md) (UI text).

You need [Node.js](https://nodejs.org/) 22.

```bash
npm install
npm run dev         # http://localhost:5173
```

## Checks before a commit

All of these must pass. CI runs them too.

| Command | What it checks |
|---|---|
| `npm test` | Unit tests (Vitest). `npm run test:changed` runs only those a change since `main` reaches |
| `npm run typecheck` | TypeScript |
| `npm run lint` | oxlint |
| `npm run lint:deps` | Imports between layers point one way ([principles.md](principles.md) §5) |

`npm run build` runs all four and then builds `dist/`. The first build needs the network: it downloads the Python packages the app ships and keeps them in `tmp/python-packages/`.

## End-to-end tests

`npm run e2e` runs the user flows on a production build against the mock server. The first time, run `npx playwright install chromium`.

```bash
npm run e2e                            # every flow
npm run e2e -- --flows chat,backup     # some flows
npm run e2e -- --changed               # the flows a change since main needs
npm run e2e -- --browser webkit        # Safari's engine (first: npx playwright install webkit)
```

A run fails on:

- a CSP violation or a console error
- a request to an origin other than the app's and the mock's
- a new serious accessibility problem (WCAG 2.1 AA, checked in Chromium only)
- a build whose sizes differ from `scripts/sizes.json`

A new flow, or one that loads other code, is recorded in `scripts/e2e/flows.json` with `npm run e2e -- --record --flows <name>`. CI runs every flow in both browsers, but those about the path tracer (`pathTracer` in the flow): run them here after changing it.

`npm run e2e:cli` tests the terminal command `nbl` as a whole against the mock. It uses Playwright's Chromium too.

## Other commands

| Command | What it does | Needs |
|---|---|---|
| `npm run sizes` | Compares what users download with `scripts/sizes.json`. `-- --write` records new sizes | |
| `npm run perf` | Compares the UI performance of two versions ([scripts/perf/README.md](../scripts/perf/README.md)) | Playwright's Chromium |
| `npm run shell-diff` | Compares the app's shell with bash and GNU coreutils in an Ubuntu 24.04 container | Docker |
| `npm run bpy-diff` | Compares the output of bpy scripts with Blender's ([bpy.md](bpy.md)) | Blender 5.3 at `~/Applications/Blender-5.3.0.app`, or its path in `BLENDER` |
| `npm run pathtracer:webgl2` | Checks a few small pictures of the WebGL2 path tracer. Run it after changing a shader ([scripts/pathtracer/README.md](../scripts/pathtracer/README.md)) | A GPU. Without one, add `-- --software` |
| `npm run build:cli` | Builds the pages of `nbl` into `cli/web/` ([guide.md](guide.md#in-the-terminal-nbl)). `-- --mock` builds them against the mock server | |
| `npm run tags:update` | Rebuilds the bundled list of Danbooru tags from the newest list in its archive. Check the counts it prints, then commit the file | Network |

AX tests check how well a model can use the app's tools. How to run one is in [scripts/ax/README.md](../scripts/ax/README.md).

| Command | What it does |
|---|---|
| `npm run ax:view` | Rewrites the record of what models are sent (`scripts/ax/view/`). `npm test` fails while it is out of date |
| `npm run ax:list` | Lists the scenarios that use given tools |
| `npm run ax:call` | Runs a tester's tool calls in the app and prints the results |
| `npm run ax:check` | Grades a session |

Building for production is covered in [self-hosting.md](self-hosting.md).

## Mock server

The mock server stands in for the providers, so you can use the app without real keys or costs.

```bash
npm run mock        # on http://localhost:8787
```

In another terminal, start the app with the addresses of the mocks you want:

```bash
VITE_VENICE_BASE_URL=http://localhost:8787/api/v1 \
VITE_ANTHROPIC_BASE_URL=http://localhost:8787/anthropic/v1 \
VITE_TAVILY_BASE_URL=http://localhost:8787/tavily \
VITE_JINA_BASE_URL=http://localhost:8787/jina \
VITE_MODELS_DEV_BASE_URL=http://localhost:8787/models-dev \
npm run dev
```

| Mock | Key | Variable | Address |
|---|---|---|---|
| Venice | `mock-key` | `VITE_VENICE_BASE_URL` | `http://localhost:8787/api/v1` |
| Anthropic | `mock-ant` | `VITE_ANTHROPIC_BASE_URL` | `http://localhost:8787/anthropic/v1` |
| Gemini | `mock-gem` | `VITE_GEMINI_BASE_URL` | `http://localhost:8787/gemini/v1beta` |
| OpenAI | `mock-oai` | `VITE_OPENAI_BASE_URL` | `http://localhost:8787/openai/v1` |
| OpenRouter | `mock-or` | `VITE_OPENROUTER_BASE_URL` | `http://localhost:8787/openrouter/api/v1` |
| Together | `mock-tg` | `VITE_TOGETHER_BASE_URL` | `http://localhost:8787/together/v1` |
| Tavily | `tvly-mock` | `VITE_TAVILY_BASE_URL` | `http://localhost:8787/tavily` |
| Jina Reader | none | `VITE_JINA_BASE_URL` | `http://localhost:8787/jina` |
| models.dev | none | `VITE_MODELS_DEV_BASE_URL` | `http://localhost:8787/models-dev` |

A provider without its variable is the real one.

The mock is also three servers on your own device. Enter one of these as the address of the **Local** connection. The key is optional: `mock-local`.

- Ollama: `http://localhost:8787/ollama/v1`
- LM Studio: `http://localhost:8787/lmstudio/v1`. Its models have a short context, and longer input ends in LM Studio's error.
- vLLM: `http://localhost:8787/local/v1`. It refuses tools.

### How the mocks behave

The mocks refuse (400) what the real API would refuse, such as a reasoning effort, image size or video option the model does not take.

- **Anthropic**: Claude Mock 5 thinks by default, Claude Mock 4.6 only when asked, and Claude Mock never. Each answer says which thinking type and effort the request asked for, and how many thinking blocks came back.
- **OpenAI**: chat uses the Responses API. Each answer says which effort and summary the request asked for, and how many reasoning items came back.
- **OpenRouter**: the usage says what the prompt cache read and wrote. Mock Claude caches only what the request marks.
- **Images**: Venice, OpenAI, Gemini and OpenRouter return a generated PNG.
- **Videos**: Venice, OpenRouter and Gemini return a short clip after a few polls.

### Keywords

A keyword in a message changes what the mock does. **Type keywords exactly as written here, in Japanese, whatever the UI language is.** They work on the Venice mock unless noted. The comments at the top of the files in `scripts/mock/` name a few more, for tests.

**Answers**

| Keyword | What happens |
|---|---|
| `思考`, `think` | An answer with reasoning (as a field, or in a `<think>` tag) |
| `コード` | Code blocks |
| `実行できる例` | JS, Python and HTML code blocks that run |
| `長文` | A long answer |
| `画像` | Markdown with outside images, which the app must block |
| `xss` | Dangerous HTML, which the app must sanitize |
| `エラー` | An error in the middle of the answer |
| `残高` | An error for no balance left |
| `盗用` | Takes an extra $2 off the balance, as if someone else used the key |

**Failures** (Venice, Anthropic, Gemini and OpenAI, each in its API's own shape)

- All four: `#err:auth`, `#err:balance`, `#err:rate`, `#err:model`, `#err:context`, `#err:policy`, `#err:overloaded`, `#err:server`, `#err:timeout`, `#err:network` (drops the connection)
- Venice, Anthropic and Gemini: `#err:stream` (an error after the answer started)
- Venice and Gemini: `#err:daily` (a rate limit with no wait given)

In a Venice image prompt, they fail the image request.

**Tools**

`#call <tool> <JSON>` calls any tool the chat offers with those arguments, and answers with the start of its result. It must be the whole message.

| Keyword | What the mock does |
|---|---|
| `検索` | Searches with `web_search` (Tavily). With `読んで` too, it then reads a result |
| `ページを読んで` | Reads a page with `fetch_url` |
| `レポートにまとめて` | Writes a file with `write_file` |
| `追記して` | Appends to a file with `bash` (`>>`) |
| `結論を直して` | Edits a file with `edit_file` |
| `全部読んで` | Reads a file with `read_file` |
| `スクリプトを書いて` | Writes a script with a syntax error. `スクリプトを直して` then fixes it with `edit_file` |
| `計算して` | Runs `node -e` in `bash` |
| `ページを作って` | Writes an HTML page and the script it loads |
| `ゲームを作って` | Writes a page that counts its animation frames, and tries it with `preview_page` |
| `ページの見た目を確かめて` | Tries a page with a screenshot. Needs Mock Anonymized Frontier, which sees images |
| `絵を描いて` | Makes an image with `generate_image` |
| `絵をページに入れて` | After `絵を描いて`, in a chat without a working folder: moves the image in with `bash` (`mv` from its `/attachments/` path) and writes a page that shows it |
| `この写真をイラストにして` | With an image attached: calls `generate_image` with it as a reference. First choose a model that takes references in image mode, such as Mock Image Edit |
| `スキル` | Loads the first skill |
| `<name> のスクリプトを実行して` | Loads the skill named and runs its `scripts/hello.js`. With `止まらない` too, it runs `scripts/loop.js` |
| `スクリプト付きのスキルを作って` | Writes the skill `form-filler` with a script, and runs it |
| `作って`, `直して` | In a conversation that uses skill-creator: writes the skill `mock-notes` |

`追記して`, `結論を直して` and `全部読んで` need a file in the working folder.

**Built-in search and reasoning**

| Keyword | Mock | What happens |
|---|---|---|
| `検索`, `天気` | Anthropic, Gemini, OpenAI | Uses the provider's built-in search |
| `一時停止` | Anthropic | With a search: pauses the turn after it (`pause_turn`) |
| `道具` | Anthropic, OpenAI | Calls tools before answering. OpenAI makes two calls in one response |
| `思考を省略` | Anthropic | Leaves out the text of the thinking |
| `未認証` | OpenAI | Refuses the reasoning summary, as for an organization that is not verified |

**Image and video prompts**

| Keyword | What happens |
|---|---|
| `違反` | Refused for content policy: images on Venice, videos on all three video mocks. Venice also suggests another prompt |
| `ぼかし` | A blurred image (Venice) |
| `#hold` | A video request that is never answered (Venice) |
