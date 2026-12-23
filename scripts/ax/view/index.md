# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1454 | 208 | 305 | 1967 |
| [working-folder](working-folder.md) | 2603 | 208 | 254 | 3065 |
| [network-off](network-off.md) | 2603 | 208 | 254 | 3065 |
| [web-off](web-off.md) | 2233 | 208 | 254 | 2695 |
| [python-off](python-off.md) | 2603 | 208 | 254 | 3065 |
| [skill-loaded](skill-loaded.md) | 1454 | 208 | 457 | 2119 |
| [tasks-ended](tasks-ended.md) | 2603 | 208 | 617 | 3428 |
| [task-done](task-done.md) | 3265 | 208 | 418 | 3891 |
| [task-failed](task-failed.md) | 3265 | 208 | 443 | 3916 |
| [task-running](task-running.md) | 3265 | 208 | 338 | 3811 |
| [task-page](task-page.md) | 3265 | 208 | 338 | 3811 |
| [task-goes-on](task-goes-on.md) | 3265 | 208 | 541 | 4014 |
| [task-goes-on-failed](task-goes-on-failed.md) | 3265 | 208 | 496 | 3969 |
| [task-goes-on-nothing](task-goes-on-nothing.md) | 3265 | 208 | 538 | 4011 |
| [attachment](attachment.md) | 2603 | 208 | 331 | 3142 |
| [images](images.md) | 3265 | 208 | 334 | 3807 |
| [images-text-only](images-text-only.md) | 3265 | 208 | 326 | 3799 |
| [image-bookmarks](image-bookmarks.md) | 2116 | 208 | 384 | 2708 |
| [image-models](image-models.md) | 2116 | 208 | 363 | 2687 |
| [made-image](made-image.md) | 2116 | 208 | 620 | 2944 |
| [changed-outside](changed-outside.md) | 2603 | 208 | 468 | 3279 |
| [garden-site](garden-site.md) | 2603 | 208 | 312 | 3123 |
| [long-session](long-session.md) | 2603 | 208 | 3226 | 6037 |
| [weekly-notes](weekly-notes.md) | 2603 | 208 | 280 | 3091 |
| [small-model](small-model.md) | 2603 | 208 | 229 | 3040 |
| [page-api](page-api.md) | 1454 | 208 | 354 | 2016 |
| [page-api-site](page-api-site.md) | 3264 | 208 | 276 | 3748 |
| [photo-album](photo-album.md) | 2603 | 208 | 229 | 3040 |
| [mug-shot](mug-shot.md) | 2603 | 208 | 338 | 3149 |
| [animated-scene](animated-scene.md) | 2603 | 208 | 293 | 3104 |
| [animated-clips](animated-clips.md) | 2603 | 208 | 292 | 3103 |
| [driving-game](driving-game.md) | 2603 | 208 | 273 | 3084 |
| [all-tools](all-tools.md) | 2859 | 208 | 254 | 3321 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
