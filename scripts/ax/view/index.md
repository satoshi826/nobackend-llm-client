# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1238 | 309 | 3 | 1550 |
| [working-folder](working-folder.md) | 2846 | 323 | 3 | 3172 |
| [skill-loaded](skill-loaded.md) | 2234 | 330 | 140 | 2704 |
| [attachment](attachment.md) | 2863 | 313 | 85 | 3261 |
| [images](images.md) | 3257 | 314 | 28 | 3599 |
| [images-text-only](images-text-only.md) | 3155 | 314 | 28 | 3497 |
| [made-image](made-image.md) | 2305 | 309 | 243 | 2857 |
| [changed-outside](changed-outside.md) | 2846 | 323 | 216 | 3385 |
| [all-tools](all-tools.md) | 3084 | 323 | 3 | 3410 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
