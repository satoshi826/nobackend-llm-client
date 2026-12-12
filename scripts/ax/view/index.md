# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1122 | 159 | 208 | 1489 |
| [working-folder](working-folder.md) | 2160 | 159 | 195 | 2514 |
| [network-off](network-off.md) | 2081 | 159 | 195 | 2435 |
| [web-off](web-off.md) | 1762 | 92 | 195 | 2049 |
| [python-off](python-off.md) | 2100 | 159 | 195 | 2454 |
| [skill-loaded](skill-loaded.md) | 1629 | 159 | 371 | 2159 |
| [attachment](attachment.md) | 2160 | 159 | 272 | 2591 |
| [images](images.md) | 2535 | 159 | 215 | 2909 |
| [images-text-only](images-text-only.md) | 2433 | 159 | 215 | 2807 |
| [made-image](made-image.md) | 1738 | 159 | 448 | 2345 |
| [changed-outside](changed-outside.md) | 2160 | 159 | 409 | 2728 |
| [garden-site](garden-site.md) | 2160 | 159 | 253 | 2572 |
| [long-session](long-session.md) | 2160 | 159 | 3108 | 5427 |
| [weekly-notes](weekly-notes.md) | 2160 | 159 | 221 | 2540 |
| [small-model](small-model.md) | 2159 | 159 | 170 | 2488 |
| [page-api](page-api.md) | 1150 | 159 | 257 | 1566 |
| [page-api-site](page-api-site.md) | 2311 | 159 | 217 | 2687 |
| [all-tools](all-tools.md) | 2634 | 159 | 195 | 2988 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
