# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1384 | 106 | 208 | 1698 |
| [working-folder](working-folder.md) | 2333 | 106 | 195 | 2634 |
| [skill-loaded](skill-loaded.md) | 1891 | 106 | 365 | 2362 |
| [attachment](attachment.md) | 2333 | 106 | 272 | 2711 |
| [images](images.md) | 2708 | 106 | 215 | 3029 |
| [images-text-only](images-text-only.md) | 2606 | 106 | 215 | 2927 |
| [made-image](made-image.md) | 2000 | 106 | 448 | 2554 |
| [changed-outside](changed-outside.md) | 2333 | 106 | 409 | 2848 |
| [garden-site](garden-site.md) | 2333 | 106 | 224 | 2663 |
| [long-session](long-session.md) | 2333 | 106 | 3095 | 5534 |
| [weekly-notes](weekly-notes.md) | 2333 | 106 | 221 | 2660 |
| [small-model](small-model.md) | 2333 | 106 | 170 | 2609 |
| [page-api](page-api.md) | 1412 | 106 | 257 | 1775 |
| [all-tools](all-tools.md) | 2633 | 106 | 195 | 2934 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
