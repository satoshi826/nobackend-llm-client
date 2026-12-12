# Design system — "Moonlight"

The rules every screen follows: principles for judgment calls (§1), concrete rules with how to check them (§2), and the tokens (§3). It states what is true now; how and why it got here is in the git history. `src/tokens.css` implements the tokens (for the app, the key vault and the fetch page): change a value in both, in the same commit.

## 1. Principles

1. **Quiet glass on a dark night.** A near-black ground, a few large, slow, desaturated light blobs behind, and translucent "glass" panels on top. The light sets the mood; it never competes with the text.
2. **Color means something.** Silver is the only accent (focus, selection, the primary action). Green = protected / private, amber = relayed / caution, rose = danger / error. Features do not get their own colors (no violet skills, green attachments, fuchsia images, sky web search): they are told apart by icon and label. Charts are the one place with more colours: their data series take the `--series-*` palette in its fixed order and always come with a legend or a label.
3. **Consistent everywhere.** The same kind of thing looks, moves and reads the same wherever it appears, so what the user learns in one place holds in every other: the app's model is learned by using it. Before adding UI, find where the app already does the same thing and do it that way.
4. **Shared components, not copies.** UI that should be the same is one component (`components/ui/`, `components/settings/settings-ui.tsx`), used everywhere; a screen never re-creates it with its own markup and classes. A continuous setting, for example, is always the shared `Slider`, never a bare range input. Copies drift apart, and a fix then reaches only one of them.
5. **Icons carry meaning.** Actions, navigation and kinds of things get an icon, so they are recognized at a glance, in any of the three languages and in narrow space. One meaning has one icon everywhere; icon-only buttons always have `aria-label` and a tooltip.
6. **Motion explains, never decorates.** Things appear (rise / fade), the background drifts slowly, controls respond on hover/press. Everything stops under `prefers-reduced-motion`.
7. **No layout shift.** What is on screen never moves unless the user moved it: content that arrives later (images, highlighted code, fonts, loaded data, a toast) has its space reserved or floats over the page, and nothing pushes what the user is reading or about to press.
8. **Text first.** Body copy stays high-contrast (≥ 4.5:1 on its glass); secondary text never drops below 4.5:1 at ≤ 14 px.

## 2. Rules

- **A container keeps its size.** Switching tabs, selection or hover never resizes a dialog, panel or row, and never moves what is around it. *Why:* a moving frame shifts what the user was about to press. *Check:* switch every tab / item and measure the container.
- **Text is never crushed, and nothing runs off the screen.** A control with a label never shrinks below its text; in a row that runs out of room, the free text wraps instead; a popover, menu or toast fits the screen. *Check:* every screen at 320 px wide, popovers, toasts and an answer's table included.
- **Scroll areas reach the edge of their surface.** No empty strip is left beside a scrollbar. *Check:* scroll every long area at 1100 px wide.
- **Clickable looks clickable, and only that.** Everything clickable has the pointer cursor, a hover state and the press response; nothing else has them; disabled controls show not-allowed. *Check:* hover each control.
- **Fit the input device.** On touch devices no text field is focused automatically unless typing is the only way on (the on-screen keyboard would cover the screen); anything shown only on hover is always shown on touch. Enter in the composer inserts a newline on touch devices. The app holds still under a finger as an app does: the page neither pulls to refresh nor bounces, a list's scrolling stops at its ends without moving what is behind, a tap leaves no grey flash, and controls and bars (buttons, tabs, menus, headers, navigation) neither select their text nor open the long-press menu; what the user may copy (messages, code, fields, file contents) stays selectable. On a phone the drawer follows the finger: a swipe to the right on the main area (not from the screen's left edge, which is the system's Back) opens it, one to the left on it or beside it closes it, and let go it settles open or closed by how far it is out or how fast it moved; a swipe that starts up or down, or on what scrolls sideways, a field or selected text, stays theirs. *Check:* open the screen with touch emulation (375 px) and watch the keyboard and focus; long-press a button and a message; swipe the drawer open and closed over a conversation and a code block (the e2e flow `drawer-swipe`).
- **Selection is shown one way.** The selected item gets a background that slides to it (segmented controls, side tabs, the conversation list and the Files tab's list). *Check:* any new selectable list uses the same shared highlight.
- **Open and close one way.** Anything that opens and closes has its chevron at the right end, pointing down, turned up while open, and its content opens with the height animation. *Check:* no `<details>`, no left-hand or sideways chevrons, no "show / hide" label swaps.
- **Destructive actions look the same and always ask first.** An icon-only delete turns red only under the pointer; a labelled one is the danger button with the trash icon. Anything that cannot be undone is confirmed before it runs (the vault page uses its in-page confirm card). *Check:* every delete, clear and wipe.
- **A busy control keeps its label and width.** While it works, a spinner takes the place of its icon (or covers the label where there is no icon); the text does not change to "…ing". *Check:* start each slow action and watch the control.
- **A press answers at once; what takes long comes after.** On the press, everything that needs no stored data follows it (the selection, the title, a page's header, the input box, the frame of what opens), drawn before what takes long to draw (a screen of many entries). Work the answer does not need to be drawn (counts, estimates, getting another screen ready) runs after it is drawn, in a task of its own. A screen or a dialog whose code is large loads that code when it is first opened. What has to be read or loaded replaces what was shown in one step when it arrives; only a wait past 200 ms shows a placeholder, shaped and placed like what it stands for (messages stand at the bottom), so the content that takes its place moves nothing. What is still shown meanwhile does nothing. A spinner stands only for work under way (a busy control, something being made), never for content on its way. On a phone (`npm run perf -- --phone --cpu 6`), what was pressed shows as chosen within 100 ms (`selected`). *Why:* a press that changes nothing looks missed, work in the same task as the answer holds it and the next press back, a placeholder that flashes for a moment is noise, and a spinner says nothing of what will show. *Check:* switch between a short and a long conversation, and between the chat and the Files tab, and watch both sides; every press that opens or switches something has a scenario in `npm run perf` with its `selected` and its long tasks after the press (`tbt`), run as well with `--phone --cpu 6`.
- **Every change the user makes on screen moves, one way per kind.** A press that changes what is shown moves the change with CSS animations of the elements themselves, of their transform and opacity only, in the kind its relation to what was there names (§3.5): going in or back (`nav`), opening or closing something over the screen (`layer`: a menu or a dropdown too), putting a sibling in the place of another (`swap`), or the same screen changing its layout (`reflow`). What the user did not cause (an answer streaming in, a file changed elsewhere, a toast) and typing never move this way; under reduced motion the change is made at once. *Why:* a change that jumps leaves the user to find what changed and where it came from, and one motion per kind teaches the app's map. *Check:* every press that changes the screen has its kind; a new screen, dialog or list takes one of the four, never an animation of its own.
- **A file or an image opens in the one preview, over the screen it was opened from.** Wherever it is opened (the Files tab, a chat, an attachment), it shows in the same layer, translucent so that screen shows behind it, filling the screen on a phone; it steps through what it was opened with. Closing it (Esc, its close button, Back) returns to that screen as it was, its scroll and selection unchanged. *Why:* the screen behind keeps the user's place, and a file shows the same way wherever it was opened, so it is learned once. *Check:* open a text from a folder and an image from a chat, step, then close each with Esc and with Back.
- **Back closes the topmost layer.** A dialog, a menu, a page inside a dialog, the phone's drawer and the preview each take a place in the browser's history as they open, and Back closes the topmost one only, as Esc does; closed any other way, it gives its place back, so Back then goes where it would have gone without it. A reload does not bring a layer back but the preview, whose file has an address. On a phone the chat list (the drawer) is the place under the screen, as in a phone's own apps: Back from a conversation or the Files tab shows it, and Back from it leaves the app. *Why:* on a phone, Back is how a layer is closed, and a Back that leaves the app or changes the screen behind loses the user's place. *Check:* the e2e flows `back-closes` and `phone-back`.
- **Every interactive element is reachable by keyboard.** Visible `:focus-visible` ring, Tab stays inside an open dialog, Esc closes the topmost one, focus returns to the opener. A region that scrolls on its own (a command's output, a code view) takes focus too, so arrows and Page Down read it. A list to choose from is a list of buttons with the chosen one marked (`aria-current`), not buttons inside a listbox. *Check:* go through the screen with Tab, Enter and Esc.
- **No browser dialogs.** No `alert()` / `confirm()` / `prompt()`; confirmations are in-app dialogs.
- **Nothing hides what it is.** A control without words shows its name, and text cut off with an ellipsis shows in full, on hover (after 0.4 s) and on keyboard focus, in the app's own tooltip, never the browser's `title`. It sits where it covers least: below (above when there is no room), and for text cut off in a narrow column such as the sidebar, beside the column, level with the row. Its accessible name contains the words it shows, and a control repeated on every row names its row ("Actions for {name}"). *Why:* an icon or a cut-off name the user cannot read is a guess, and someone using a screen reader or voice control must find the control others see. *Check:* hover and Tab through the screen; every icon-only control and every cut-off text says what it is; `npm run e2e` (axe).
- **Settings are grouped lists.** Each group of settings is one card under its heading, with any note about the whole group above or below the card. Inside, one setting per row, rows divided by lines: its name and a short hint (one or two lines) on the left, its control on the right, a wide control (a model choice, a text, a picker) on a second line. A hint, a group's note or a footnote stays in view only when someone choosing the setting needs it every time, the first time and the tenth: a warning about data loss, cost or security, or a consequence they would not expect. What is needed but long, or needed only once (how it works, why, edge cases), goes behind the help button beside the setting's or the group's name; what the name or the control already says is not written. The help button is the help icon; its text shows in the app's tooltip on hover, on keyboard focus and on a tap, above the setting's row, so it covers neither the control nor what it explains, and screen readers read it as the button's description. Settings that only matter while a switch is on open under that switch, recessed, and are not shown while it is off. Groups stand well apart (32 px). *Why:* where a group ends and which settings belong together is seen before anything is read, and text that is always in view but read once buries the warnings. *Check:* every settings tab at 375 px: no setting outside a card, no faded setting waiting for a switch, no hint longer than two lines, every text in view passes the first-and-tenth-time test, and no warning about data loss, cost or security is behind a help button.
- **Only what can work is shown.** An action appears only while what it needs is there (a key, a model, its item); an active one stays so it can be turned off. *Why:* a button that ends in an error teaches that buttons may not work. *Check:* every screen with no keys, and after removing an answer's key or source.
- **An error says what to do, and offers it.** Its text says what happened and what to do in the app's words, with the provider's own message only under Details; what the app can do about it (open the keys, compact, regenerate, another model) is a button on the error. *Why:* a provider's message is in its own terms, and a step the user has to look for is a dead end. *Check:* each error kind with the mock (`#err:<kind>`, README).

### When UI changes

1. Find where the app already does the same thing; reuse that component or extract a shared one (§1.3, §1.4).
2. View the screen at 320, 768 and 1100 px, and once with touch emulation.
3. Switch every tab / mode on the screen and confirm nothing resizes or shifts.
4. Go through it with the keyboard only.
5. If a problem slipped through, name the principle or rule it broke; if none covers it, propose one for this document, then check the rest of the app against it.

## 3. Tokens

### 3.1 Color

| Token | Value | Use |
|---|---|---|
| `--bg` | `#07080d` | Page ground |
| `--glow-1` / `--glow-2` / `--glow-3` | `#64748b` / `#6366f1` / `#94a3b8` | Background light blobs (opacity 0.30 / 0.24 / 0.13, blur 110–120 px): the Moonlight set and the default. Settings → 表示 → 背景 can pick another light set and its drift speed (0 holds it still; a change never makes the light jump), or replace the light with a solid colour or the user's picture, darkened so text stays readable |
| `--glass` | `rgba(255,255,255,.06)` | Panels (sidebar, header, cards, composer) |
| `--glass-strong` | `rgba(255,255,255,.11)` | Raised / hovered glass, active row |
| `--sunken` | `rgba(0,0,0,.35)` | Fields, segmented controls inside glass |
| `--line` | `rgba(255,255,255,.12)` | Panel borders, dividers, edges of fields and selects |
| `--line-strong` | `rgba(255,255,255,.24)` | Hover borders, focused fields |
| `--ink` | `#e7e9f3` | Body |
| `--ink-strong` | `#ffffff` | Headings, selected items |
| `--muted` | `#a3a8bd` | Secondary text, captions |
| `--faint` | `#868ba3` | Group labels, placeholders (≥ 12 px only) |
| `--accent` | `#cbd5e1` | Primary button fill, focus ring, selection |
| `--accent-ink` | `#0b0d17` | Text/icons on `--accent` |
| `--accent-soft` | `rgba(203,213,225,.14)` | Selected chips, the user's bubble |
| `--accent-text` | `#e2e8f0` | Links, chips and running spinners in the accent colour |
| `--ok` / `--ok-soft` | `#6ee7b7` / `rgba(52,211,153,.16)` | private, success |
| `--warn` / `--warn-soft` | `#fcd34d` / `rgba(251,191,36,.14)` | relayed, caution |
| `--danger` / `--danger-soft` | `#fda4af` / `rgba(244,63,94,.16)` | errors, destructive actions |
| `--scrim` | `rgba(0,0,0,.5)` | Fields laid over an image |
| `--series-1` … `--series-8` | `#3987e5` `#d95926` `#199e70` `#c98500` `#d55181` `#0ca30c` `#9085e9` `#e66767` | Data series in charts, in this order (validated for colour-blind separation on the dark surface); nothing else uses them |
| `--series-other` | `#7d8196` | Entries past the coloured ones (providers past the eighth, models and conversations past the period's top seven), and providers no longer connected |
| `--mode-image-from` / `--mode-image-to` | `#67e8f9` / `#a78bfa` | The edge of the input box and of the image chip while image mode is on: a 1 px gradient from one to the other. Nothing else uses them |
| `--mode-video-from` / `--mode-video-to` | `#fdba74` / `#f9a8d4` | The same for video mode. Only for that edge: they do not mean caution or danger, though their hues are near `--warn` and `--danger` |

**Dark only for now**: the light theme is not offered (`DARK_ONLY` in `state/settings.ts`; the theme picker is hidden and the stored setting is kept). When it comes back, it uses the same token names with light values (`:root` in `src/tokens.css`): ground `#eceef4`, white glass, slate accent `#334155`.

### 3.2 Glass

`background: var(--glass); border: 1px solid var(--line); backdrop-filter: blur(36px) saturate(140%)`. Floating surfaces (composer, menus, toasts, dialogs) add `--shadow-float` (`0 20px 60px rgba(0,0,0,.35)`) and a stronger blur (40–48 px); the composer, dialogs, menus and toasts mix `--bg` into their fill so what scrolls behind them does not wash them out.

### 3.3 Type

Inter, then the system's Japanese font (Hiragino Sans, Noto Sans JP, Yu Gothic UI). The conversation's text (messages, the composer) and code (code blocks, inline code, the editor, command output: everything in the monospace font) start with the family the user chose in Settings → 表示 (from the device's fonts, or, where the browser cannot list them, from the fonts the systems come with that the device shows), before these; the rest of the UI stays in the app's font. Sizes: 11 (chips, badges), 12 (captions), 13 (secondary), 14 (UI default), 15 (message body, input), 18 (section titles), 24 (screen titles). Weights 400 / 500 / 600. Line height 1.7–1.8 for message text, 1.4 for UI.

### 3.4 Space, radius, size

- Spacing scale (px): 4, 6, 8, 12, 16, 20, 24, 32.
- Radius: 4–6 (tags, inline code, checkboxes, small text buttons), 8 (images, rows, small cards), 10 (buttons, selects, segmented items), 12 (fields, code blocks, lists), 16 (message bubbles, toasts, floating bars), 18 (file cards, the file editor), 22 (dialogs, panels, composer, sidebar), 999 (pills, badges, round buttons).
- Control heights: 34 (compact chips / toolbar buttons), 40 (default buttons, fields), 44 (primary actions, send). Every target is at least 24 × 24 px, or has no other target within 24 px (WCAG 2.5.8).

### 3.5 Motion

| Name | Spec |
|---|---|
| `drift` | Background blobs, 22–30 s ease-in-out loop, translate ≤ 140 px, scale 0.95–1.15 |
| `rise` | New message / card: 0.6 s cubic-bezier(.2,.7,.2,1), from 10 px below + transparent |
| `press` | Everything clickable: scale .97 on active, 80 ms |
| `hover` | Color / background / border 200 ms on every interactive element (base layer in styles.css); icons in buttons grow slightly; cards that open something lift 2 px (`lift`) |
| `slide` | Segmented indicators, switch knob: 300 ms ease-out (knob: spring) |
| `collapse` | Accordions: grid rows 0fr ↔ 1fr + opacity, 300 ms |
| `fade-in` | The selection bar, placeholders: 220 ms |
| `mode` | Image / video mode's edge fading in and out, and what takes another's place when a mode is switched (the chip beside the mode's, the send button's icon) fading in: 500 ms, cubic-bezier(.4,0,.2,1) |
| `caret` | Streaming caret pulse, 2 s |
| `pulse` | Opacity pulse, 2 s: the dot of a conversation being written, the reasoning icon while a model thinks, placeholders |
| `shimmer` | "Working…" text sweep 1.8 s linear |
| `nav` | Going in or back (into a folder of the Files tab and up, the file preview, Settings' page, a phone's Settings list and page): 200 ms ease-out. What comes in moves from ahead (on a phone from the right edge, on a wide layout 2.5 rem) as what it replaces moves 30% (1 rem) behind and fades; Back the other way |
| `layer` | Something opening over the screen and closing (a dialog, a confirmation, the phone's drawer, a sheet, a menu): a dialog, a sheet and a confirmation fade in, a menu grows from 96% as it fades in, 200 ms ease-out; a drawer comes in from its edge. What is under it stays. Closing is the same backwards, 150 ms ease-in. A layer that comes or goes of itself, not by a press, does not move |
| `swap` | Another of the same level in the place of the one shown (another conversation, a sidebar tab, a sibling folder chosen in the Files tab's sidebar, another Settings tab): the old fades out as the new fades in, 200 ms ease-out, moving 1 rem the way the chosen one lies in its list; in place where the items have no order (a new chat and a temporary one). The highlight of a column's selected row slides to the one chosen in the same time; a conversation's row shows as chosen at the press, and the swap starts once that is drawn. On a phone, what changes under the drawer as it closes changes at once |
| `reflow` | The same screen changing its layout by a press (a setting that shows or hides rows, a background kind, a pin, a conversation or files deleted): what stays moves to its new place, what comes or goes fades, 250 ms ease-out. The item pressed shows as it is now as it moves |

`nav`, `layer`, `swap` and `reflow` are CSS animations of the elements themselves, of transform (translate, scale) and opacity only, so they move without laying out or painting the page again. The change is made at once: what comes in is drawn in its place and moves from where it comes, what goes leaves as a copy of it drawn where it was, and the page, what moves included, keeps taking presses. A part moves one way at a time: a new change ends the one under way.

All animations are disabled under `prefers-reduced-motion: reduce`.
