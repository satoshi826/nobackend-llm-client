# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1088 | 159 | 208 | 1455 |
| [working-folder](working-folder.md) | 2126 | 159 | 195 | 2480 |
| [network-off](network-off.md) | 2046 | 159 | 195 | 2400 |
| [python-off](python-off.md) | 2067 | 159 | 195 | 2421 |
| [skill-loaded](skill-loaded.md) | 1595 | 159 | 371 | 2125 |
| [attachment](attachment.md) | 2126 | 159 | 272 | 2557 |
| [images](images.md) | 2501 | 159 | 215 | 2875 |
| [images-text-only](images-text-only.md) | 2399 | 159 | 215 | 2773 |
| [made-image](made-image.md) | 1704 | 159 | 448 | 2311 |
| [changed-outside](changed-outside.md) | 2126 | 159 | 409 | 2694 |
| [garden-site](garden-site.md) | 2126 | 159 | 253 | 2538 |
| [long-session](long-session.md) | 2126 | 159 | 3108 | 5393 |
| [weekly-notes](weekly-notes.md) | 2126 | 159 | 221 | 2506 |
| [small-model](small-model.md) | 2125 | 159 | 170 | 2454 |
| [page-api](page-api.md) | 1116 | 159 | 257 | 1532 |
| [page-api-site](page-api-site.md) | 2277 | 159 | 217 | 2653 |
| [all-tools](all-tools.md) | 2600 | 159 | 195 | 2954 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
