# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `src/model-view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1244 | 307 | 3 | 1554 |
| [working-folder](working-folder.md) | 2846 | 323 | 3 | 3172 |
| [skill-loaded](skill-loaded.md) | 2234 | 327 | 140 | 2701 |
| [attachment](attachment.md) | 2864 | 313 | 85 | 3262 |
| [images](images.md) | 3257 | 314 | 28 | 3599 |
| [images-text-only](images-text-only.md) | 3155 | 314 | 28 | 3497 |
| [all-tools](all-tools.md) | 3084 | 323 | 3 | 3410 |
