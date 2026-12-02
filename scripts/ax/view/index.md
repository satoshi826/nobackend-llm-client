# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1320 | 106 | 213 | 1639 |
| [working-folder](working-folder.md) | 2479 | 106 | 216 | 2801 |
| [skill-loaded](skill-loaded.md) | 1892 | 106 | 371 | 2369 |
| [attachment](attachment.md) | 2492 | 106 | 294 | 2892 |
| [images](images.md) | 2886 | 106 | 238 | 3230 |
| [images-text-only](images-text-only.md) | 2784 | 106 | 238 | 3128 |
| [made-image](made-image.md) | 1961 | 106 | 454 | 2521 |
| [changed-outside](changed-outside.md) | 2479 | 106 | 430 | 3015 |
| [garden-site](garden-site.md) | 2478 | 106 | 244 | 2828 |
| [long-session](long-session.md) | 2479 | 106 | 3152 | 5737 |
| [weekly-notes](weekly-notes.md) | 2477 | 106 | 242 | 2825 |
| [small-model](small-model.md) | 2478 | 106 | 191 | 2775 |
| [all-tools](all-tools.md) | 2779 | 106 | 216 | 3101 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
