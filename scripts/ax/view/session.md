# Session: editing the sales report

The turns of the scene [long-session](long-session.md), run as the app runs them: the model reads, writes and edits files, runs the folder's script, searches with grep, deletes a file with rm, and writes a README; before the third turn the user adds a skill. The user's messages, in order:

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
| 1 | 1 | 3074 | 0 | 3074 |
| 1 | 2 | 3187 | 3074 | 113 |
| 1 | 3 | 3356 | 3187 | 169 |
| 1 | 4 | 4131 | 3356 | 775 |
| 2 | 1 | 4269 | 4131 | 138 |
| 2 | 2 | 5123 | 4269 | 854 |
| 2 | 3 | 5413 | 5123 | 290 |
| 3 | 1 | 5653 | 5413 | 240 |
| 3 | 2 | 5730 | 5653 | 77 |
| 3 | 3 | 5793 | 5730 | 63 |
| 4 | 1 | 5839 | 5793 | 46 |
| 4 | 2 | 5901 | 5839 | 62 |
| 5 | 1 | 5932 | 5901 | 31 |
| 5 | 2 | 5992 | 5932 | 60 |
| 5 | 3 | 6179 | 5992 | 187 |
| 5 | 4 | 6368 | 6179 | 189 |
| 6 | 1 | 6506 | 6368 | 138 |
| 6 | 2 | 7360 | 6506 | 854 |
| 7 | 1 | 6442 | 3114 | 3328 |
| 7 | 2 | 6611 | 6442 | 169 |
| 7 | 3 | 6860 | 6611 | 249 |
| 8 | 1 | 6890 | 6860 | 30 |
| All |  | 122609 | 111473 | 11136 |
| Turn starts | (2 on) | 41531 | 37580 | 3951 |
