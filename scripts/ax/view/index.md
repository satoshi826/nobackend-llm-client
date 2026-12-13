# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1184 | 159 | 241 | 1584 |
| [working-folder](working-folder.md) | 2334 | 159 | 195 | 2688 |
| [network-off](network-off.md) | 2334 | 159 | 195 | 2688 |
| [web-off](web-off.md) | 1969 | 159 | 195 | 2323 |
| [python-off](python-off.md) | 2334 | 159 | 195 | 2688 |
| [skill-loaded](skill-loaded.md) | 1184 | 159 | 404 | 1747 |
| [attachment](attachment.md) | 2334 | 159 | 272 | 2765 |
| [images](images.md) | 2693 | 159 | 267 | 3119 |
| [images-text-only](images-text-only.md) | 2693 | 159 | 260 | 3112 |
| [made-image](made-image.md) | 1543 | 159 | 533 | 2235 |
| [changed-outside](changed-outside.md) | 2334 | 159 | 409 | 2902 |
| [garden-site](garden-site.md) | 2334 | 159 | 253 | 2746 |
| [long-session](long-session.md) | 2334 | 159 | 3108 | 5601 |
| [weekly-notes](weekly-notes.md) | 2334 | 159 | 221 | 2714 |
| [small-model](small-model.md) | 2334 | 159 | 170 | 2663 |
| [page-api](page-api.md) | 1184 | 159 | 290 | 1633 |
| [page-api-site](page-api-site.md) | 2334 | 159 | 217 | 2710 |
| [all-tools](all-tools.md) | 2808 | 159 | 195 | 3162 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
