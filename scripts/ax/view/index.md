# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1461 | 208 | 305 | 1974 |
| [working-folder](working-folder.md) | 2610 | 208 | 254 | 3072 |
| [network-off](network-off.md) | 2610 | 208 | 254 | 3072 |
| [web-off](web-off.md) | 2240 | 208 | 254 | 2702 |
| [python-off](python-off.md) | 2610 | 208 | 254 | 3072 |
| [skill-loaded](skill-loaded.md) | 1461 | 208 | 457 | 2126 |
| [tasks-ended](tasks-ended.md) | 2610 | 208 | 617 | 3435 |
| [task-done](task-done.md) | 3272 | 208 | 418 | 3898 |
| [task-failed](task-failed.md) | 3272 | 208 | 443 | 3923 |
| [task-running](task-running.md) | 3272 | 208 | 338 | 3818 |
| [task-page](task-page.md) | 3272 | 208 | 338 | 3818 |
| [task-goes-on](task-goes-on.md) | 3272 | 208 | 541 | 4021 |
| [task-goes-on-failed](task-goes-on-failed.md) | 3272 | 208 | 496 | 3976 |
| [task-goes-on-nothing](task-goes-on-nothing.md) | 3272 | 208 | 538 | 4018 |
| [attachment](attachment.md) | 2610 | 208 | 331 | 3149 |
| [images](images.md) | 3272 | 208 | 334 | 3814 |
| [images-text-only](images-text-only.md) | 3272 | 208 | 326 | 3806 |
| [image-bookmarks](image-bookmarks.md) | 2123 | 208 | 384 | 2715 |
| [image-models](image-models.md) | 2123 | 208 | 363 | 2694 |
| [made-image](made-image.md) | 2123 | 208 | 620 | 2951 |
| [changed-outside](changed-outside.md) | 2610 | 208 | 468 | 3286 |
| [garden-site](garden-site.md) | 2610 | 208 | 312 | 3130 |
| [long-session](long-session.md) | 2610 | 208 | 3226 | 6044 |
| [weekly-notes](weekly-notes.md) | 2610 | 208 | 280 | 3098 |
| [small-model](small-model.md) | 2610 | 208 | 229 | 3047 |
| [page-api](page-api.md) | 1461 | 208 | 354 | 2023 |
| [page-api-site](page-api-site.md) | 3271 | 208 | 276 | 3755 |
| [photo-album](photo-album.md) | 2610 | 208 | 229 | 3047 |
| [mug-shot](mug-shot.md) | 2610 | 208 | 338 | 3156 |
| [animated-scene](animated-scene.md) | 2610 | 208 | 293 | 3111 |
| [animated-clips](animated-clips.md) | 2610 | 208 | 292 | 3110 |
| [driving-game](driving-game.md) | 2610 | 208 | 273 | 3091 |
| [all-tools](all-tools.md) | 2866 | 208 | 254 | 3328 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
