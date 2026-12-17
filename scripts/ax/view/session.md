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
| 1 | 1 | 2807 | 0 | 2807 |
| 1 | 2 | 2920 | 2807 | 113 |
| 1 | 3 | 3089 | 2920 | 169 |
| 1 | 4 | 3864 | 3089 | 775 |
| 2 | 1 | 4002 | 3864 | 138 |
| 2 | 2 | 4856 | 4002 | 854 |
| 2 | 3 | 5146 | 4856 | 290 |
| 3 | 1 | 5324 | 5146 | 178 |
| 3 | 2 | 5401 | 5324 | 77 |
| 3 | 3 | 5464 | 5401 | 63 |
| 4 | 1 | 5510 | 5464 | 46 |
| 4 | 2 | 5572 | 5510 | 62 |
| 5 | 1 | 5603 | 5572 | 31 |
| 5 | 2 | 5663 | 5603 | 60 |
| 5 | 3 | 5850 | 5663 | 187 |
| 5 | 4 | 6039 | 5850 | 189 |
| 6 | 1 | 6177 | 6039 | 138 |
| 6 | 2 | 7031 | 6177 | 854 |
| 7 | 1 | 6113 | 2847 | 3266 |
| 7 | 2 | 6282 | 6113 | 169 |
| 7 | 3 | 6531 | 6282 | 249 |
| 8 | 1 | 6561 | 6531 | 30 |
| All |  | 115805 | 105060 | 10745 |
| Turn starts | (2 on) | 39290 | 35463 | 3827 |
