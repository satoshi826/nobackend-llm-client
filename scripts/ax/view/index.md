# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `src/model-view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1244 | 278 | 3 | 1525 |
| [working-folder](working-folder.md) | 2843 | 323 | 3 | 3169 |
| [skill-loaded](skill-loaded.md) | 2203 | 298 | 140 | 2641 |
| [attachment](attachment.md) | 2860 | 304 | 19 | 3183 |
| [all-tools](all-tools.md) | 3081 | 323 | 3 | 3407 |
