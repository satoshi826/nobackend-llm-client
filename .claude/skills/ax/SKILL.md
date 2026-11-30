---
name: ax
description: Run the AX scenarios (scripts/ax) for the tools a change touches, each with a fresh tester subagent, grade them and write the results file. Use when the owner asks to run AX, an AX test or the AX scenarios, or when a tool is added or the way one is called changes (docs/principles.md §7).
---

# AX run

What the scenarios are and how a run is graded: `scripts/ax/README.md`.

1. **Pick the scenarios.** The ids the owner names; else `npm run -s ax:list -- --tools <tools>` for the tools the change touches, or `npm run -s ax:list -- --changed <base>` (a change to results does not show there: name its tools). Say which you picked and why. A run that checks a fix also takes the held-out variants of the scenario that prompted it (`ax:list` marks them).
2. **Start every tester at once.** For each scenario (model: haiku unless the owner names others; one tester per scenario and model):
   - `npm run -s ax:call -- --session <id>-<model>-1 --scenario <id>` (session names in lowercase, e.g. `s1-haiku-1`).
   - Spawn a fresh subagent (`general-purpose`, the model, in the background) whose prompt is the tester prompt in the README filled in: the scenario's first request (`scripts/ax/scenarios.ts`), the session name, this repository's folder and the scene file's absolute path. Nothing else: not the shortest path, the check, the source or this skill. It may run only the ax:call command.
3. **Grade each as it ends:** `npm run -s ax:check -- --session <name> --record <model>`. A tester that went past 12 calls or stopped without an answer is graded as it is.
4. **Rerun twice** (sessions `-2`, `-3`, fresh testers) only the scenarios that failed or took more than twice the shortest calls plus one; grade them the same way.
5. **Report** to the owner, from the results file (`scripts/ax/results/<date>-<commit>.md`): passes per scenario and model against the last run, the criteria not met, and, from the testers' notes, what misled them (the words of a description, a result or a path). Changes to consider are proposals; the next run checks them. A proposal never puts a scenario's specifics (library, file and folder names, versions, paths, styles) into a description or the system prompt, even when a tester asks for it: it fixes by behaviour or by result text (README, "Fixing what a run finds").
