# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1184 | 159 | 241 | 1584 |
| [working-folder](working-folder.md) | 2255 | 159 | 195 | 2609 |
| [network-off](network-off.md) | 2255 | 159 | 195 | 2609 |
| [web-off](web-off.md) | 1890 | 159 | 195 | 2244 |
| [python-off](python-off.md) | 2255 | 159 | 195 | 2609 |
| [skill-loaded](skill-loaded.md) | 1184 | 159 | 404 | 1747 |
| [attachment](attachment.md) | 2255 | 159 | 272 | 2686 |
| [images](images.md) | 2614 | 159 | 267 | 3040 |
| [images-text-only](images-text-only.md) | 2614 | 159 | 260 | 3033 |
| [made-image](made-image.md) | 1543 | 159 | 533 | 2235 |
| [changed-outside](changed-outside.md) | 2255 | 159 | 409 | 2823 |
| [garden-site](garden-site.md) | 2255 | 159 | 253 | 2667 |
| [long-session](long-session.md) | 2255 | 159 | 3108 | 5522 |
| [weekly-notes](weekly-notes.md) | 2255 | 159 | 221 | 2635 |
| [small-model](small-model.md) | 2255 | 159 | 170 | 2584 |
| [page-api](page-api.md) | 1184 | 159 | 290 | 1633 |
| [page-api-site](page-api-site.md) | 2255 | 159 | 217 | 2631 |
| [all-tools](all-tools.md) | 2729 | 159 | 195 | 3083 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
