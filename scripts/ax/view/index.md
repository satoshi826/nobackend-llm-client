# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1320 | 106 | 213 | 1639 |
| [working-folder](working-folder.md) | 2561 | 106 | 216 | 2883 |
| [skill-loaded](skill-loaded.md) | 1974 | 106 | 371 | 2451 |
| [attachment](attachment.md) | 2573 | 106 | 294 | 2973 |
| [images](images.md) | 2968 | 106 | 238 | 3312 |
| [images-text-only](images-text-only.md) | 2866 | 106 | 238 | 3210 |
| [made-image](made-image.md) | 1961 | 106 | 454 | 2521 |
| [changed-outside](changed-outside.md) | 2561 | 106 | 430 | 3097 |
| [garden-site](garden-site.md) | 2559 | 106 | 244 | 2909 |
| [long-session](long-session.md) | 2561 | 106 | 3152 | 5819 |
| [weekly-notes](weekly-notes.md) | 2558 | 106 | 242 | 2906 |
| [small-model](small-model.md) | 2558 | 106 | 191 | 2855 |
| [all-tools](all-tools.md) | 2861 | 106 | 216 | 3183 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
