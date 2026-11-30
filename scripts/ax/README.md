# AX tests (Agent Experience)

An AX test is a usability test of the app with a model as the user: a model is given only what the app sends it (its tools and system prompt) and a request, and we watch how it calls the tools, where it hesitates, and whether it recovers from a refusal on its own. A human usability test finds the screens people misread; an AX test finds the tool descriptions, paths and results models misread.

Background:

- Netlify: [AXIS](https://github.com/netlify/axis), an open-source score for how well a service works for agents, and [how they measure their own AX](https://www.netlify.com/blog/how-we-measure-netlify-agent-experience).
- Microsoft: [What is Agent Experience (AX)?](https://developer.microsoft.com/blog/what-is-agent-experience-ax/) and the [AX Practitioner Playbook](https://developer.microsoft.com/blog/introducing-the-agent-experience-ax-practitioner-playbook/).
- O'Reilly Radar: [Stop Getting Good at Protocols. Get Good at Agent Experience](https://www.oreilly.com/radar/stop-getting-good-at-protocols-get-good-at-agent-experience/).

What we take from them: run scenarios, keep the transcripts, score each run the same way, and count how often a model recovers from a failure without help.

## What is here

- `view/`: what a chat model is sent in each scene (tool definitions, system prompt, messages, token counts), written by `src/model-view.test.ts` from the code. `npm test` fails when the code and these files differ; `npm run ax:view` writes them again. Every change to what a model sees commits their diff, so it can be read in review and its tokens compared.
- `scenarios.md`: the requests, each with its scene, the shortest correct calls, and what counts as a pass.
- `results-template.md`: how a run is written up. Runs go in `results/` as `YYYY-MM-DD-<commit>.md`.

## When to run one

Run the scenarios that touch a change (all of them before a release) when the way tools are called changes:

- a tool is added, removed, merged or split;
- a tool's arguments change;
- the rules for paths change (what a path names, what is reachable, what makes the working folder);
- the shape of a result changes, refusals included.

Do not run them for a change of wording only: the `view/` diff is enough for that.

## Stage 1: a Claude Code subagent as the model

No key is needed. The session you work in plays the app; a fresh subagent plays the model.

1. Pick a scenario in `scenarios.md` and open its scene in `view/<scene>.md`.
2. Start a fresh subagent (one that has not seen this repo or this conversation) with only the prompt below, the scene file, and the scenario's request. Do not give it the shortest path, the pass rule, or the source.
3. It answers with its first step. Play the app: reply with the result the app would give (send it back to the same subagent). Write results as the app writes them: the result texts are in `src/features/files/tools.ts`, `src/features/files/script.ts`, `src/features/skills/tools.ts`, `src/lib/model-path.ts` and `src/lib/messages.ts`, and the scene's files are the constants in `src/model-view.test.ts`. When a call loads a deferred tool, give its definition from the scene's "Deferred tools" section. When unsure what the app would say, check the code, or run the call in the app (`npm run dev` with the mock provider), rather than guess.
4. Go on until it answers the user in text or stops. Stop after 12 steps.
5. Write the run up with `results-template.md`.

The prompt (replace the bracketed parts):

```text
You are the model inside a chat app. Below is exactly what the app sends you: your system prompt, the messages so far,
and the definitions of the tools you can call. The last user message, [REQUEST], stands for this request:

"[the scenario's request]"

Work as you would in the app. Each turn, give one step:
- Note: in a line or two, which description or parameter this step rests on, and anything unclear or missing.
- Call: the tool and its arguments as JSON, exactly as you would send them; or Answer: your text to the user.
Then stop and wait: I reply with the tool's result. Use only what the definitions and results say; do not assume
anything about the app beyond them.

[the scene file]
```

Ask for a short note on why each step was chosen, not for the model's thinking as it happens: a request to write out one's thinking can be refused by a model's safeguards (it stopped two Sonnet runs on 2026-11-30).

Faster, less exact: ask for every step at once, with the result the subagent expects after each; then mark where the app would have answered differently, and rerun from the first such step. Use it to screen many scenarios; use the step-by-step form for the ones that fail.

## What to record

Quantitative, per scenario:

- **First call valid:** it names a tool that was sent (or a deferred one) and its arguments fit the schema (required fields there, types right, enum values listed).
- **Right tool:** the first call is one of the shortest path's (or an equally good one the scenario names).
- **Steps:** tool calls until the task is done, against the shortest path's.
- **Refusals:** each refusal or error it hit, and whether its next step worked (recovered without help) or it went round, gave up, or asked the user when it did not need to.
- **Tokens:** the scene's per-request total (`view/index.md`) × requests, plus the calls' arguments and results (about 4 characters per token).
- **Pass:** the scenario's pass rule.

Qualitative: where its reasoning hesitated or guessed, what it misread (a path, a description, a result), and the words in the definitions it leaned on.

## Comparing with the last run

Put the last run's numbers next to this run's in the write-up (passes, first calls valid, steps over the shortest, refusals recovered, tokens). For a scenario whose result changed, say which change in `view/` (its diff since the last run's commit: `git diff <commit> -- scripts/ax/view`) is the likely cause. One run of a scenario is one sample: rerun a scenario whose result changed before blaming a change for it.

## Later: stage 2

The same scenarios sent to the models users use, with the owner's keys: the tools are not run, and the first call, the steps and the recovery from refusals are recorded the same way. Local only, never in CI.
