# Session: editing the sales report

The turns of the scene [long-session](long-session.md), run as the app runs them: the model reads, writes and edits files, runs the folder's script, searches, loads delete_file and deletes a file, and writes a README; before the third turn the user adds a skill. The user's messages, in order:

1. Make a page that charts the sales by region.
2. Make the bars blue.
3. Which region sold the most, and how much did north sell?
4. Delete notes.md, it is out of date.
5. Add a README that says what each file is.
6. Does the chart page still read the data from data/sales.csv?
7. Add a link to the chart on the front page.
8. Thanks, that is all.

Written by `scripts/ax/view.test.ts` from the code; `npm run ax:view` writes it again. Each request is the tools, the system prompt and the messages, in the order a prompt cache reads them; "Same as before" counts the tokens from its start up to the first piece (the tools, the system prompt, a message) that differs from the request before it: what a provider’s prompt cache can serve. Tokens are estimated as the app estimates them, over the JSON sent.

| Turn | Step | Tokens | Same as before | New |
| --- | --- | --- | --- | --- |
| 1 | 1 | 3292 | 0 | 3292 |
| 1 | 2 | 3405 | 3292 | 113 |
| 1 | 3 | 3574 | 3405 | 169 |
| 1 | 4 | 4349 | 3574 | 775 |
| 2 | 1 | 4502 | 4349 | 153 |
| 2 | 2 | 5356 | 4502 | 854 |
| 2 | 3 | 5646 | 5356 | 290 |
| 3 | 1 | 5829 | 5646 | 183 |
| 3 | 2 | 5896 | 5829 | 67 |
| 3 | 3 | 5968 | 5896 | 72 |
| 4 | 1 | 6014 | 5968 | 46 |
| 4 | 2 | 6202 | 0 | 6202 |
| 4 | 3 | 6264 | 6202 | 62 |
| 5 | 1 | 6389 | 6264 | 125 |
| 5 | 2 | 6495 | 6389 | 106 |
| 5 | 3 | 6682 | 6495 | 187 |
| 5 | 4 | 6871 | 6682 | 189 |
| 6 | 1 | 7016 | 6871 | 145 |
| 6 | 2 | 7870 | 7016 | 854 |
| 7 | 1 | 6931 | 3441 | 3490 |
| 7 | 2 | 7100 | 6931 | 169 |
| 7 | 3 | 7349 | 7100 | 249 |
| 8 | 1 | 7379 | 7349 | 30 |
| All |  | 136379 | 118557 | 17822 |
| Turn starts | (2 on) | 44060 | 39888 | 4172 |
