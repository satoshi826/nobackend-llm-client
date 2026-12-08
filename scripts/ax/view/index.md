# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1229 | 159 | 208 | 1596 |
| [working-folder](working-folder.md) | 2134 | 159 | 195 | 2488 |
| [skill-loaded](skill-loaded.md) | 1737 | 159 | 365 | 2261 |
| [attachment](attachment.md) | 2134 | 159 | 272 | 2565 |
| [images](images.md) | 2509 | 159 | 215 | 2883 |
| [images-text-only](images-text-only.md) | 2407 | 159 | 215 | 2781 |
| [made-image](made-image.md) | 1845 | 159 | 448 | 2452 |
| [changed-outside](changed-outside.md) | 2134 | 159 | 409 | 2702 |
| [garden-site](garden-site.md) | 2134 | 159 | 224 | 2517 |
| [long-session](long-session.md) | 2134 | 159 | 3095 | 5388 |
| [weekly-notes](weekly-notes.md) | 2134 | 159 | 221 | 2514 |
| [small-model](small-model.md) | 2134 | 159 | 170 | 2463 |
| [page-api](page-api.md) | 1257 | 159 | 257 | 1673 |
| [all-tools](all-tools.md) | 2434 | 159 | 195 | 2788 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
