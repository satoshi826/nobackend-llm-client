# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `src/model-view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1441 | 278 | 3 | 1722 |
| [working-folder](working-folder.md) | 3033 | 347 | 3 | 3383 |
| [skill-loaded](skill-loaded.md) | 2450 | 298 | 140 | 2888 |
| [attachment](attachment.md) | 3032 | 312 | 19 | 3363 |
| [all-tools](all-tools.md) | 3301 | 347 | 3 | 3651 |
