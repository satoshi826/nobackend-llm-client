# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1227 | 106 | 213 | 1546 |
| [working-folder](working-folder.md) | 2835 | 106 | 216 | 3157 |
| [skill-loaded](skill-loaded.md) | 2220 | 106 | 371 | 2697 |
| [attachment](attachment.md) | 2852 | 106 | 294 | 3252 |
| [images](images.md) | 3246 | 106 | 238 | 3590 |
| [images-text-only](images-text-only.md) | 3144 | 106 | 238 | 3488 |
| [made-image](made-image.md) | 2294 | 106 | 454 | 2854 |
| [changed-outside](changed-outside.md) | 2835 | 106 | 430 | 3371 |
| [long-session](long-session.md) | 2936 | 106 | 3296 | 6338 |
| [all-tools](all-tools.md) | 3073 | 106 | 216 | 3395 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
