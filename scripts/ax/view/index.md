# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1264 | 159 | 241 | 1664 |
| [working-folder](working-folder.md) | 2352 | 159 | 195 | 2706 |
| [network-off](network-off.md) | 2352 | 159 | 195 | 2706 |
| [web-off](web-off.md) | 1987 | 159 | 195 | 2341 |
| [python-off](python-off.md) | 2352 | 159 | 195 | 2706 |
| [skill-loaded](skill-loaded.md) | 1264 | 159 | 404 | 1827 |
| [attachment](attachment.md) | 2352 | 159 | 272 | 2783 |
| [images](images.md) | 2711 | 159 | 267 | 3137 |
| [images-text-only](images-text-only.md) | 2711 | 159 | 260 | 3130 |
| [made-image](made-image.md) | 1623 | 159 | 533 | 2315 |
| [changed-outside](changed-outside.md) | 2352 | 159 | 409 | 2920 |
| [garden-site](garden-site.md) | 2352 | 159 | 253 | 2764 |
| [long-session](long-session.md) | 2352 | 159 | 3108 | 5619 |
| [weekly-notes](weekly-notes.md) | 2352 | 159 | 221 | 2732 |
| [small-model](small-model.md) | 2352 | 159 | 170 | 2681 |
| [page-api](page-api.md) | 1264 | 159 | 290 | 1713 |
| [page-api-site](page-api-site.md) | 2352 | 159 | 217 | 2728 |
| [all-tools](all-tools.md) | 2826 | 159 | 195 | 3180 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
