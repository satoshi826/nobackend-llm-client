# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1227 | 106 | 213 | 1546 |
| [working-folder](working-folder.md) | 2840 | 106 | 216 | 3162 |
| [skill-loaded](skill-loaded.md) | 2220 | 106 | 371 | 2697 |
| [attachment](attachment.md) | 2857 | 106 | 294 | 3257 |
| [images](images.md) | 3251 | 106 | 238 | 3595 |
| [images-text-only](images-text-only.md) | 3149 | 106 | 238 | 3493 |
| [made-image](made-image.md) | 2294 | 106 | 454 | 2854 |
| [changed-outside](changed-outside.md) | 2840 | 106 | 430 | 3376 |
| [garden-site](garden-site.md) | 2839 | 106 | 244 | 3189 |
| [long-session](long-session.md) | 2941 | 106 | 3296 | 6343 |
| [weekly-notes](weekly-notes.md) | 2837 | 106 | 242 | 3185 |
| [all-tools](all-tools.md) | 3078 | 106 | 216 | 3400 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
