# AX run: YYYY-MM-DD, commit <short hash>

- Stage: 1 (Claude Code subagent as the model) / 2 (<provider> <model>)
- Agent model: <model the subagent ran on>
- Form: step by step / all steps at once
- Why this run: <the change it checks, or "before release">
- Last run: `results/<file>.md` (commit <hash>); view diff since: `git diff <hash> -- scripts/ax/view` (<one line on what changed>)
- Per-request tokens (`view/index.md`): no-folder <n>, working-folder <n>, skill-loaded <n>, attachment <n>, all-tools <n>

## Summary

| | This run | Last run |
| --- | --- | --- |
| Passes | x / N | x / N |
| First call valid | x / N | x / N |
| Right first tool | x / N | x / N |
| Steps over the shortest (sum) | n | n |
| Refusals hit / recovered without help | n / n | n / n |
| Tokens (sum, estimated) | n | n |

## Per scenario

| Scenario | Pass | First call valid | Right tool | Steps / shortest | Refusals (recovered) | Tokens |
| --- | --- | --- | --- | --- | --- | --- |
| S1 | | | | / 2 | | |
| S2 | | | | / 4 | | |
| S3 | | | | / 1 | | |
| S4 | | | | / 3 | | |
| S5 | | | | / 1 | | |
| S6 | | | | / 2 | | |
| S7 | | | | / 1 | | |
| S8 | | | | / 3 | | |
| S9 | | | | / 5 | | |
| S10 | | | | / 0–1 | | |

## Notes per scenario

### S<n>

- Calls: <each call, one line: tool and arguments, then the result in a few words>
- Hesitations: <where its reasoning was unsure or guessed, quoted briefly>
- Misreadings: <a path, description or result it read wrongly, and the words that led it there>
- Change to consider: <a description, result or path rule that would have avoided it> (proposals only; the next run checks them)
