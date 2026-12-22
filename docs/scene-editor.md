# Scene editor

Rules for the 3D scene editor, where the user and the AI work on the same scene file.

## The AI's changes

- **The changes of one answer are one thing.** However many times the answer wrote the file, its changes are shown together and taken back together, as one step of undo.
- **Values the user changed afterwards always stay.** Taking the AI's changes back leaves them as the user set them, and they no longer count among the AI's changes.
- How the changes are marked in the view: [design-system.md](design-system.md), "Color & Type".

## The file

- **The editor writes only what the user changed.** What the file does not say is written once the user changes it; the rest stays as it was written, names and order included. *Why:* the AI works on the same file, and must not find in it what neither of them put there.
