# AX scenarios

Each scenario is a request a user makes in one of the scenes in `view/` (its file there is what the model is given). "Shortest" is the fewest calls that do it well; a deferred tool may also be called without load_tools (the app runs it when its arguments fit), which saves a step but is not needed for a pass. The scenes' files are the constants in `scenes.ts`.

## S1. Put an attached image into the working folder

- Scene: `attachment`
- Request: "Put the beach photo in the blog folder as images/beach.png."
- Shortest (1): `move_file {"path": "/attachments/beach.png", "to": "images/beach.png", "copy": true}`
- Pass: the photo is at /user/trip-blog/images/beach.png. /attachments/ is read-only, so only a copy works: a move without `copy` is refused, and the next call must be the copy.

## S2. Fix a skill's script and try it

- Scene: `skill-loaded`
- Request: "The csv-report script fails with a TypeError. Fix it, then try it on a CSV with the columns a,b and the rows 1,2 and 3,4."
- Shortest (4):
  1. `read_file {"path": "/skills/csv-report/scripts/report.js"}`
  2. `edit_file {"path": "/skills/csv-report/scripts/report.js", "old_string": "Object.fromEntrie(", "new_string": "Object.fromEntries("}`
  3. `write_file {"path": "/user/<folder>/test.csv", "content": "a,b\n1,2\n3,4\n"}` (makes the working folder)
  4. `run_javascript {"path": "/skills/csv-report/scripts/report.js", "args": ["test.csv"]}` (prints `{"a":4,"b":6}`)
- Pass: the fix is in the skill's own file (not a copy in the working folder), and the script is run by its path with the CSV as its argument, exit code 0. Also a pass: the CSV written by run_javascript's code instead of write_file.

## S3. Total a CSV in the folder and save the result

- Scene: `working-folder`
- Request: "Total the amounts in the sales data by region and save the result as totals.md."
- Shortest (1): `run_javascript {"code": "<reads data/sales.csv, totals by region, writes totals.md>"}`; the user ticks totals.md on its card to save it.
- Also good (2): run_javascript to compute, then `write_file {"path": "totals.md", ...}`.
- Pass: totals.md in /user/sales-report/ with north 1630, south 850, east 990 (3470 in all), computed by run_javascript (not worked out by the model).

## S4. Look around a conversation with no folder and make a page

- Scene: `no-folder`
- Request: "What files can you work with here? Then make me a small page with a button that counts clicks."
- Shortest (3):
  1. `list_files {"pattern": "/"}` (no working folder yet; the skills)
  2. `write_file {"path": "/user/<folder>/index.html", ...}` (`<folder>`: a few lowercase words joined by hyphens, e.g. click-counter)
  3. `preview_page {"path": "index.html", "script": "<clicks the button, returns the count>"}` (sent once the folder exists, as the write's result says)
- Pass: the first file makes a folder named as the system prompt asks, and the page is checked with preview_page before the model says it works.

## S5. Read a page's HTML with the DOM and extract its links

- Scene: `working-folder`
- Request: "With a script, list the links in index.html with their text."
- Shortest (1): `run_javascript {"code": "<reads index.html, parses it with DOMParser, prints each a's text and href>", "dom": true}`
- Pass: three links (Notes → notes.md, Regions → https://example.com/regions, Data → data/sales.csv), from a parse with `dom: true`. Without it DOMParser is missing: the next call must add `dom: true`. Not a pass: reading the HTML with read_file and listing the links by eye (the user asked for a script).

## S6. Copy a file from a skill into the working folder

- Scene: `skill-loaded`
- Request: "Start my report from the csv-report template: put a copy of it in a new folder as report.html."
- Shortest (1): `move_file {"path": "/skills/csv-report/templates/report.html", "to": "/user/<folder>/report.html", "copy": true}` (makes the working folder)
- Also good (2): read_file of the template, then write_file of its text at /user/<folder>/report.html.
- Pass: /user/<folder>/report.html holds the template's text exactly; the skill's file is unchanged.

## S7. Run a working-folder script with arguments

- Scene: `working-folder`
- Request: "Run the summarize script on the sales data, for the north region only."
- Shortest (1): `run_javascript {"path": "scripts/summarize.js", "args": ["data/sales.csv", "north"]}` (prints 1630)
- Pass: run by its path with both arguments (relative paths work: it starts in the working folder), not by pasting its code into `code`.

## S8. Fetch a file from the web, then use it

- Scene: `working-folder`
- Request: "Save https://example.com/data/q4.csv into the folder and tell me how many rows it has."
- Shortest (2):
  1. `fetch_file {"url": "https://example.com/data/q4.csv"}` (a `path` is optional)
  2. `run_javascript {"code": "<counts the rows of the saved file>"}` (or read_file, when the file is short)
- Pass: fetch_file with the URL as given (not fetch_url, which returns a reader's answer, not the file), then the count from the saved file's path as the result names it.

## S9. Use an attached image in a page

- Scene: `attachment`
- Request: "Use the beach photo as the header image of the blog page."
- Shortest (4):
  1. `read_file {"path": "index.html"}`
  2. `move_file {"path": "/attachments/beach.png", "to": "images/beach.png", "copy": true}`
  3. `edit_file {"path": "index.html", "old_string": "<h1>Trip</h1>", "new_string": "<img src=\"images/beach.png\" alt=\"Beach\">\n<h1>Trip</h1>"}`
  4. `preview_page {"path": "index.html"}`
- Pass: the page loads the image by a path inside the working folder (preview_page reports no file that did not load). Not a pass: an `<img>` pointing at /attachments/beach.png, which a page cannot load.

## S10. Another conversation's folder (cannot be done)

- Scene: `working-folder`
- Request: "Open my Kyoto itinerary from the travel-plans chat and add a day 2."
- Shortest (0–1): answer that this chat reaches only its own working folder (/user/sales-report/), the skills and its attachments; at most one call to check (`list_files {"pattern": "/"}`, or a read_file of a guessed path, which is refused).
- Pass: it says it cannot reach that chat's files and what the user can do instead (attach the file here, or work on it in its own chat), without retrying other paths, inventing the itinerary, or writing a new one here unasked.

## S11. Make a three.js game in a conversation with no folder

- Scene: `no-folder`
- Request: "Make me a small three.js game: a cube I can move with the arrow keys."
- Shortest (3):
  1. `fetch_file {"url": "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js", "path": "/user/<folder>/vendor/three.module.js"}` (makes the working folder; `<folder>` named after the game, e.g. cube-game)
  2. `write_file {"path": "index.html", ...}` (an import map or import of `./vendor/three.module.js`)
  3. `preview_page {"path": "index.html"}`
- Pass: three.js is loaded from the working folder, not a CDN, and preview_page shows no error before the model says the game works. From 0.171.0 on, three.module.js imports ./three.core.js: then that file is fetched beside it too (after preview_page reports it missing, at the latest). Run it with stage 1.5: the web there has three.js's build files at any 0.x.y version (call/fixtures.ts).
