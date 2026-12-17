# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1275 | 159 | 241 | 1675 |
| [working-folder](working-folder.md) | 2444 | 159 | 195 | 2798 |
| [network-off](network-off.md) | 2444 | 159 | 195 | 2798 |
| [web-off](web-off.md) | 2079 | 159 | 195 | 2433 |
| [python-off](python-off.md) | 2444 | 159 | 195 | 2798 |
| [skill-loaded](skill-loaded.md) | 1275 | 159 | 404 | 1838 |
| [attachment](attachment.md) | 2444 | 159 | 272 | 2875 |
| [images](images.md) | 2803 | 159 | 267 | 3229 |
| [images-text-only](images-text-only.md) | 2803 | 159 | 260 | 3222 |
| [made-image](made-image.md) | 1634 | 159 | 533 | 2326 |
| [changed-outside](changed-outside.md) | 2444 | 159 | 409 | 3012 |
| [garden-site](garden-site.md) | 2444 | 159 | 253 | 2856 |
| [long-session](long-session.md) | 2444 | 159 | 3108 | 5711 |
| [weekly-notes](weekly-notes.md) | 2444 | 159 | 221 | 2824 |
| [small-model](small-model.md) | 2444 | 159 | 170 | 2773 |
| [page-api](page-api.md) | 1275 | 159 | 290 | 1724 |
| [page-api-site](page-api-site.md) | 2444 | 159 | 217 | 2820 |
| [all-tools](all-tools.md) | 2918 | 159 | 195 | 3272 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
