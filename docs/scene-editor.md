# Scene editor

Rules for the 3D scene editor, where the user and the AI work on the same scene file.

## The AI's changes

- **The changes of one answer are one thing.** However many times the answer wrote the file, its changes are shown together and taken back together, as one step of undo.
- **Values the user changed afterwards always stay.** Taking the AI's changes back leaves them as the user set them, and they no longer count among the AI's changes.
- How the changes are marked in the view: [design-system.md](design-system.md), "Color & Type".

## The file

- **The editor writes only what the user changed.** What the file does not say is written once the user changes it; the rest stays as it was written, names and order included. *Why:* the AI works on the same file, and must not find in it what neither of them put there.
- **A light chosen in the file viewer is only for looking.** The editor offers it for the scene, and writes it only once the user takes it. *Why:* a file must not change because someone looked at it in another light.
- **Everything set in the file can be seen in the editor.** What cannot be edited there shows its name and value, and what the editor does not know is under "Other". *Why:* what the user cannot see, they can neither judge nor ask the AI to change.
