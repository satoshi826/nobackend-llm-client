# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1238 | 309 | 3 | 1550 |
| [working-folder](working-folder.md) | 2840 | 323 | 3 | 3166 |
| [skill-loaded](skill-loaded.md) | 2228 | 330 | 140 | 2698 |
| [attachment](attachment.md) | 2858 | 313 | 85 | 3256 |
| [images](images.md) | 3251 | 314 | 28 | 3593 |
| [images-text-only](images-text-only.md) | 3149 | 314 | 28 | 3491 |
| [all-tools](all-tools.md) | 3078 | 323 | 3 | 3404 |
