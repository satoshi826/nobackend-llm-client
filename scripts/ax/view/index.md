# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `src/model-view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1428 | 278 | 3 | 1709 |
| [working-folder](working-folder.md) | 3028 | 347 | 3 | 3378 |
| [skill-loaded](skill-loaded.md) | 2366 | 298 | 140 | 2804 |
| [attachment](attachment.md) | 3044 | 312 | 19 | 3375 |
| [all-tools](all-tools.md) | 3296 | 347 | 3 | 3646 |
