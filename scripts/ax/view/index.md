# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1421 | 208 | 305 | 1934 |
| [working-folder](working-folder.md) | 2570 | 208 | 254 | 3032 |
| [network-off](network-off.md) | 2570 | 208 | 254 | 3032 |
| [web-off](web-off.md) | 2200 | 208 | 254 | 2662 |
| [python-off](python-off.md) | 2570 | 208 | 254 | 3032 |
| [skill-loaded](skill-loaded.md) | 1421 | 208 | 457 | 2086 |
| [tasks-ended](tasks-ended.md) | 2570 | 208 | 617 | 3395 |
| [task-done](task-done.md) | 2929 | 208 | 410 | 3547 |
| [task-failed](task-failed.md) | 2929 | 208 | 435 | 3572 |
| [task-running](task-running.md) | 2929 | 208 | 330 | 3467 |
| [task-page](task-page.md) | 2929 | 208 | 330 | 3467 |
| [attachment](attachment.md) | 2570 | 208 | 331 | 3109 |
| [images](images.md) | 2929 | 208 | 326 | 3463 |
| [images-text-only](images-text-only.md) | 2929 | 208 | 319 | 3456 |
| [made-image](made-image.md) | 1780 | 208 | 597 | 2585 |
| [changed-outside](changed-outside.md) | 2570 | 208 | 468 | 3246 |
| [garden-site](garden-site.md) | 2570 | 208 | 312 | 3090 |
| [long-session](long-session.md) | 2570 | 208 | 3226 | 6004 |
| [weekly-notes](weekly-notes.md) | 2570 | 208 | 280 | 3058 |
| [small-model](small-model.md) | 2570 | 208 | 229 | 3007 |
| [page-api](page-api.md) | 1421 | 208 | 354 | 1983 |
| [page-api-site](page-api-site.md) | 2929 | 208 | 276 | 3413 |
| [photo-album](photo-album.md) | 2570 | 208 | 229 | 3007 |
| [mug-shot](mug-shot.md) | 2570 | 208 | 338 | 3116 |
| [driving-game](driving-game.md) | 2570 | 208 | 273 | 3051 |
| [all-tools](all-tools.md) | 3039 | 208 | 254 | 3501 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
