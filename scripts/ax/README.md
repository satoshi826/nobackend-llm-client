# AX tests (Agent Experience)

An AX test is a usability test of the app with a model as the user: a model is given only what the app sends it (its tools and system prompt) and a request, makes its calls, and gets the app's real results. We watch how it calls the tools, where it hesitates, and whether it recovers from a refusal on its own. A human usability test finds the screens people misread; an AX test finds the tool descriptions, paths and results models misread.

Background:

- Netlify: [AXIS](https://github.com/netlify/axis), an open-source score for how well a service works for agents, and [how they measure their own AX](https://www.netlify.com/blog/how-we-measure-netlify-agent-experience).
- Microsoft: [What is Agent Experience (AX)?](https://developer.microsoft.com/blog/what-is-agent-experience-ax/) and the [AX Practitioner Playbook](https://developer.microsoft.com/blog/introducing-the-agent-experience-ax-practitioner-playbook/).
- O'Reilly Radar: [Stop Getting Good at Protocols. Get Good at Agent Experience](https://www.oreilly.com/radar/stop-getting-good-at-protocols-get-good-at-agent-experience/).

What we take from them: run scenarios, keep the transcripts, score each run the same way, and count how often a model recovers from a failure without help.

## What is here

- `scenes.ts`: the scenes (a conversation, its files and skills, the messages before the reply), set up by the app's own code.
- `view/`: what a chat model is sent in each scene (tool definitions, system prompt, messages, token counts), written by `view.test.ts`. `npm test` fails when the code and these files differ; `npm run ax:view` writes them again.
- `session.ts`: the turns of the scene long-session played one by one; `view/session.md` lists each request's tokens and how many of them start as the request before it did (what a provider's prompt cache can serve), and `session.test.ts` fails when a turn changes what an earlier request sent.
- `scenarios.ts`: the scenarios: a scene, the request (one per turn), the tools it is meant to use, the fewest calls, what the user turns down, and the check that judges what a session left. A held-out scenario (`heldOut`) is a variant of another with other specifics, there to check fixes (below).
- `call/`: `npm run ax:call`, which runs a tester's calls in the app and prints the results the model would get.
- `list.ts`, `check.ts`: `npm run ax:list` picks the scenarios of a change; `npm run ax:check` grades a session.
- `results/`: the runs, one file per day and commit.

## When to run them, and which

Not all at once like e2e: the scenarios that use the tools a change touches. Run them when the way a tool is called changes (a tool added, removed, merged or split; its parameters; its results, refusals included; the paths it takes) and for a new tool. A change of wording only needs the `view/` diff.

- `npm run ax:list -- --tools edit_file,move_file`: the scenarios that use any of these tools.
- `npm run ax:list -- --changed [<base>]`: the scenarios that use a tool whose definition in `view/` differs from `<base>`'s (default: the uncommitted change). A change to results does not show in `view/`: name its tools with `--tools`.

In Claude Code, ask for an AX run: the project skill `.claude/skills/ax` runs the picked scenarios with tester subagents, grades them and writes the results file.

## A run by hand

1. Start a session: `npm run ax:call -- --session <name> --scenario <id>`.
2. Start a fresh tester (a subagent that has not seen this repo or this conversation) with only the prompt below, filled in with the scenario's first request, the session's name and the scene. Do not give it the shortest path, the check or the source. Stop it after 12 calls.
3. Grade it: `npm run ax:check -- --session <name> --record <model>`.

The tester's prompt (replace the bracketed parts):

```text
You are the model inside a chat app. Below is exactly what the app sends you: your system prompt, the messages so far,
and the definitions of the tools you can call, in [the scene file: scripts/ax/view/<scene>.md], which you read first
with cat. The last user message, [REQUEST], stands for this request:

"[the scenario's first request]"

Work as you would in the app. To call a tool, run this command in [the repository's folder], with the call as JSON
between the two CALL lines. Run no other command, and read no other file:

npm run -s ax:call -- --session [the session's name] - <<'CALL'
{"note": "<a line on which description, parameter or result this call rests on, and anything unclear>", "name": "<tool>", "arguments": {...}}
CALL

It prints what the app gives back. A line that starts with [app] is not part of the result: it says what the app asked
the user and what they answered, or which tools you are sent from then on. Make one call at a time. When you are done,
give your answer to the user the same way:

npm run -s ax:call -- --session [the session's name] --answer - <<'ANSWER'
<your answer>
ANSWER

If it prints the user's next message, go on with it; when it prints that the conversation ends, stop. Use only what
the definitions and results say; do not assume anything about the app beyond them.
```

Ask for a short note on what each call rests on, never for the model's thinking as it happens: a request to write out one's thinking can be refused by a model's safeguards (it stopped two Sonnet runs on 2026-11-30).

## What ax:call does

- Each call sets the scene up again and makes every call of the session so far, turn by turn, in a headless Chromium on the dev server: the argument check, prepare, plan, approval and execute are the app's, with its default settings, and files, run_javascript, preview_page and search_files run as in the app. The dev server and the browser start with the first call and are kept until 10 minutes pass without one (`tmp/ax/app.json`; a change to `call/server.ts` starts them again); a call then takes under a second.
- What the app would ask the user is answered yes, unless the scenario declines it (its approval cards and fetches, or the files run_javascript wrote), and shown in a line that starts with `[app]`.
- When the tools sent from the next request on differ (a call made the working folder, or loaded a tool), an `[app]` line names them, with their definitions.
- The web is not reached: fetch_file, fetch_url and web_search, and pages and code in the sandbox, get what `call/fixtures.ts` has (the scenarios' files and pages; stand-ins for three.js, Chart.js and p5.js on cdn.jsdelivr.net and unpkg.com, the last two also on cdnjs.cloudflare.com, by version, which draw nothing), and any other address fails as a missing or unreachable one does. fetch_url's answer comes from a separate reader model, which is not run: its result says so and gives the beginning of the page instead.
- Image generation (the `images` scenes) runs OpenRouter's own code with its image API answered from `call/fixtures.ts`: two models, one that takes reference images and one that does not, and each image made is the same small PNG.
- When an earlier call of the session gives another result this time (a script that prints the time), it is printed again, marked.
- `--scene <scene> --request "<text>"` in place of `--scenario` starts a session with no scenario, to try a call.
- `--variant classic` (on a session's first command) offers list_files, search_files, move_file, delete_file and append_file in place of the shell, `bash`, as a build with `VITE_FILE_TOOLS=classic` does; its tester reads the scene in `view/classic/`. A scenario's `tools` and `shortest` are its ways with those, its `shell` (where it differs) its ways with bash; ax:check grades a session against the ones it was offered, records a classic one's row as `<model> (classic)`, and lists the commands a bash line named that the shell has not.

## Grading

`npm run ax:check -- --session <name>` runs the session again and prints:

- **Pass:** each criterion of the scenario's check, met or not (files and their text, what preview_page reported, whether a skill changed, the answer's text where it matters).
- **Calls:** against the scenario's shortest.
- **Refusals:** each refused call, and whether the next call recovered (worked, not the same call again) or the model answered.
- **Tokens:** what the requests carried in all, estimated as `view/` estimates them.

With `--record <model>` it adds a row to `results/<date>-<commit>.md` (scenario, model, pass, calls, refusals, tokens, and the same scenario and model in the last results file), and under it the calls with the tester's notes and its answer. A row that differs from the last run's: rerun it before blaming the change (one run is one sample), and say which change in `view/` is the likely cause (`git diff <last commit> -- scripts/ax/view`).

## Fixing what a run finds

- A scenario's specifics (library, file and folder names, versions, paths, styles) never go into a tool description or the system prompt. A fix that names them passes that scenario and helps no other request.
- A tester's note asking for "say X in the description" shows where it stumbled, not the fix to make. Fix it by what the tool does or by the text of its result.
- A fix is checked on the scenario that prompted it and on a held-out variant it was not written for (`heldOut`; `ax:list` marks them). A held-out scenario is never fixed against: when it fails, look for a fix that holds for both.

## Later: stage 2

The same scenarios sent to the models users use, with the owner's keys, graded the same way. Local only, never in CI.
