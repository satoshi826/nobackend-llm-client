# Design system — "Moonlight"

Concise rules for how every screen looks, answers and moves. MUST is always, SHOULD is unless there is a reason, NEVER is never. Where no rule fits, decide by what comes first: the app always answers, nothing jumps, the same thing works the same way everywhere, and only what carries meaning stands out. A rule names kinds of things, never a screen; how it is built is in the code. The format follows Vercel's Web Interface Guidelines (MIT).

## Feedback

- MUST: Everything clickable has the pointer cursor, `hover` and `press`; nothing else has them
- MUST: Disabled controls show `not-allowed`
- MUST: Visible focus ring on `:focus-visible`
- MUST: A press draws the state of what it controls (tab, selection, switch, title, frame of what opens) before anything that needs stored data or takes long to draw (perf `selected` < 100 ms with `--phone --cpu 6`)
- MUST: Choosing what is already selected changes nothing: no motion, no loading, nothing saved. It may close the menu or drawer it was chosen in, or put the focus where the choice leads
- MUST: Work the answer does not need (counts, estimates, preparing another screen) runs after it is drawn, in its own task (perf `tbt`)
- MUST: Every press that opens or switches something has a `npm run perf` scenario
- MUST: Content that takes > 200 ms shows a placeholder shaped and placed like it; what replaces it moves nothing
- NEVER: A placeholder that flashes for < 200 ms
- MUST: A busy control keeps its label and width; a spinner takes its icon's place
- NEVER: Labels that change to "…ing"; a spinner standing for content on its way
- MUST: What stays shown while waiting does nothing
- MUST: Errors say what happened and what to do, in the app's words; the provider's message under Details
- MUST: What the app can do about an error is a button on it (open keys, compact, regenerate, another model)
- MUST: Notices announce themselves (`role="status"`, errors `role="alert"`)
- MUST: The one line above the input box shows approvals first, then tasks. *Why:* an answer waits for an approval, and nothing waits for a task

## Motion

- MUST: A change the user makes moves as one of four kinds: `nav` (in / back), `layer` (open / close over the screen), `swap` (a sibling in another's place), `reflow` (the same screen's layout)
- NEVER: A motion made for one screen instead of one of the four
- NEVER: An element that appears, disappears or resizes in one frame because of a press
- MUST: What the user did not cause arrives softly (`rise`, `fade-in`), never as one of the four
- NEVER: Animate typing or streamed text per change
- MUST: Animate `transform` and `opacity` only
- NEVER: Animate layout props (`top`, `left`, `width`, `height`) for a change of screen or layout
- NEVER: `transition: all`; list the properties
- MUST: Make the change at once and move the elements from their old place; the page keeps taking presses
- MUST: A new change ends the one under way
- MUST: What changes out of sight (under a moving layer) changes without moving
- MUST: Selection backgrounds, indicators and switch knobs slide (`slide`)
- MUST: Content that opens grows by height (`collapse`) under a chevron at the right end, turned up while open
- NEVER: `<details>`; left-hand or sideways chevrons; "show / hide" label swaps
- MUST: Honor `prefers-reduced-motion`: every change at once, the background still

## Layout

- MUST: Content that arrives later (images, highlighted code, fonts, data, notices) has its space reserved or floats over the page
- MUST: Tabs, selection and hover never resize a dialog, panel or row (check: switch every tab and item, measure the container)
- MUST: A labelled control never shrinks below its text; free text wraps
- MUST: Popovers, menus and notices fit the screen
- MUST: Scroll areas reach the edge of their surface
- MUST: Handle empty, very long and error content without breaking
- MUST: The chat keeps at least 360 px beside the pane; below 1280 px the sidebar folds into a drawer while the pane is open
- MUST: Verify at 320, 768 and 1100 px, and with touch emulation at 375 px

## Layers & Back

- MUST: Closing what opened over a screen returns that screen with its scroll and selection unchanged
- MUST: A file opened from the chat (from a card of an answer, a question or a message) opens in the pane beside the chat, on a phone in a sheet over the input box; the pane shows the file, whichever conversation is chosen, and is not a layer: Back does not close it
- MUST: Anything else opened to look at (an image an answer shows, a file of the Files tab) opens as a layer over where it was opened, never as another screen
- MUST: Back closes the topmost layer, as Esc does
- MUST: A layer takes a history entry as it opens and gives it back when closed another way
- MUST: On a phone the chat list is under every screen; Back from it leaves the app (e2e `back-closes`, `phone-back`)
- NEVER: `alert()`, `confirm()`, `prompt()`; use in-app dialogs

## Touch

- MUST: The page neither pulls to refresh nor bounces (`overscroll-behavior: none`); lists stop at their ends (`contain`)
- MUST: No tap flash (`-webkit-tap-highlight-color: transparent`)
- MUST: Controls and bars neither select text nor open the long-press menu; what the user may copy stays selectable
- MUST: Inputs ≥ 16 px on touch, so iOS does not zoom
- NEVER: Autofocus a field on touch unless typing is the only way on
- MUST: What shows on hover always shows on touch
- MUST: Enter in a multi-line field adds a line on touch, sends on desktop
- MUST: A gesture belongs to where it starts: the screen's edge to the system; something that scrolls that way, a field or selected text to the content; only the rest to the app
- MUST: App gestures follow the finger and settle by distance or speed (e2e `drawer-swipe`)
- MUST: Every gesture has a button and keyboard alternative

## Keyboard & Names

- MUST: Every control reachable by keyboard; Tab stays inside an open dialog; focus returns to the opener
- MUST: A region that scrolls on its own takes focus
- MUST: Hit targets ≥ 24 × 24 px, or no other target within 24 px (WCAG 2.5.8)
- MUST: Icon-only controls and text cut off with an ellipsis show their words in the app's tooltip on hover (0.4 s) and focus, placed where it covers least
- NEVER: The browser's `title` tooltip
- MUST: Accessible names contain the words shown; a control repeated on every row names its row
- NEVER: A control inside another control; a list to choose from is buttons with the chosen one marked (`aria-current`)
- MUST: One meaning, one icon; actions, navigation and kinds of things each have one
- MUST: A way of moving between two values (linear, step, ease in, out) shows as a small icon of its curve, and values that differ among the things chosen as a dash; each keeps its name in words (label or tooltip)
- SHOULD: An action that asks for more before it runs ends with `…`
- MUST: UI words follow [writing.md](writing.md) (check: `npm run e2e` runs axe)

## Settings

- MUST: Each group is one card under its heading; one setting per row: name and a hint (≤ 2 lines) left, control right, a wide control on a second line
- MUST: Settings that matter only while a switch is on open under it, recessed, and are hidden while it is off
- MUST: Text in view passes the first-and-tenth-time test: kept only if needed every time (data loss, cost, security, an unexpected result)
- MUST: What is needed once goes behind the help button beside the name: one or two sentences on what happens when it is on
- NEVER: In a hint or a help, facts that do not change the choice, or what the name or control already says
- MUST: Groups stand 32 px apart (check: every settings tab at 375 px)

## Actions with consequences

- MUST: An action shows only while what it needs is there; an active one stays so it can be turned off
- MUST: What cannot be undone asks first, in an in-app dialog
- MUST: An icon-only delete turns red only under the pointer; a labelled one is the danger button with the trash icon

## Consistency

- MUST: Before adding UI, find where the app does the same thing and do it that way
- MUST: UI that should be the same is one shared component (`components/ui/`, `components/settings/settings-ui.tsx`)
- NEVER: Re-create a shared component with its own markup (a bare range input instead of `Slider`)
- MUST: A value that cannot be edited sits in the same row layout as one that can, as plain text. *Why:* it must be found where its kind is looked for, and not look like a field that fails to answer

## Color & Type

- MUST: Silver is the only accent (focus, selection, primary action)
- MUST: Green = protected, amber = relayed / caution, rose = danger / error
- NEVER: A color of a feature's own; tell features apart by icon and label
- MUST: In a view (the scene editor's), what the AI changed is marked by a dashed outline and words, never by color; a solid outline means selection only
- MUST: A mode that changes what sending makes edges the input box with its gradient (`--mode-*`), the one exception
- MUST: Charts take `--series-*` in order, with a legend or labels
- MUST: Body text ≥ 4.5:1 on its glass; secondary text ≤ 14 px too
- MUST: `font-variant-numeric: tabular-nums` where numbers are compared
- MUST: The user's chosen fonts apply to what they read (messages, code); controls keep the app's font
- SHOULD: Only the background's slow drift decorates

## Tokens

Colours and motion timings are in `src/tokens.css` (the app, the key vault, the fetch page); the code holds the values.

| Token | Use |
|---|---|
| `--bg` | Page ground |
| `--glow-*` | The background light (Settings can replace it, darkened so text stays readable) |
| `--glass` / `--glass-strong` | Panels / raised, hovered or active glass |
| `--sunken` | Fields and segmented controls inside glass |
| `--line` / `--line-strong` | Borders, dividers / hover, focus |
| `--ink` / `--ink-strong` / `--muted` / `--faint` | Body / headings, selection / secondary / labels, placeholders (≥ 12 px) |
| `--accent`, `-ink`, `-soft`, `-text` | The silver accent: fill, text on it, soft fill, accent text |
| `--ok`, `--warn`, `--danger` (`-soft`) | Protected, caution, danger |
| `--scrim` | Fields over an image |
| `--series-1…8`, `--series-other` | Chart series only |
| `--mode-*` | A sending mode's edge only |
| `--shadow-float` | Floating surfaces |

- Glass: `--glass`, a `--line` border, backdrop blur; floating surfaces add `--shadow-float`, a stronger blur, and mix `--bg` into the fill. Dark only for now.
- Type: Inter, then the system's Japanese font; 11 / 12 / 13 / 14 (UI) / 15 (messages) / 18 / 24; weights 400 / 500 / 600; line height 1.7–1.8 messages, 1.4 UI.
- Space: 4, 6, 8, 12, 16, 20, 24, 32.
- Radius grows with the surface: 4–6 tags, 8 rows and images, 10 buttons, 12 fields and code, 16 bubbles and notices, 22 dialogs and panels, 999 pills.
- Control heights: 34 compact, 40 default, 44 primary.

| Motion | What moves, and how |
|---|---|
| `hover` | Colour, background, border, 200 ms; button icons grow slightly; cards that open something lift 2 px |
| `press` | Scale .97, 80 ms |
| `slide` | Selection, indicators, knobs, 300 ms |
| `collapse` | Height with opacity, 300 ms |
| `rise` / `fade-in` | Arriving without a press: from 10 px below, 0.6 s / a fade, 220 ms |
| `nav` (`--nav`) | The new comes from ahead (the right edge on a phone) as the old moves back and fades; Back reversed |
| `layer` (`--layer`, `--layer-out`) | A dialog fades, a menu grows from 96% as it fades, a drawer comes from its edge; closing reversed and shorter; what is under it stays |
| `swap` (`--swap`) | Cross-fade, moving the way the chosen one lies in its list; in place where items have no order |
| `reflow` (`--reflow`) | What stays moves to its new place; what comes or goes fades |
| `mode` | A sending mode's edge and what it swaps, 500 ms |
| `drift` | The background light, 22–30 s loops |
| `pulse` / `caret` / `shimmer` | Something working: a pulsing dot or icon, the streaming caret, the "Working…" sweep |
