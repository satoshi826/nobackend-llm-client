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
| 1 | 1 | 2608 | 0 | 2608 |
| 1 | 2 | 2721 | 2608 | 113 |
| 1 | 3 | 2890 | 2721 | 169 |
| 1 | 4 | 3665 | 2890 | 775 |
| 2 | 1 | 3803 | 3665 | 138 |
| 2 | 2 | 4657 | 3803 | 854 |
| 2 | 3 | 4947 | 4657 | 290 |
| 3 | 1 | 5125 | 4947 | 178 |
| 3 | 2 | 5202 | 5125 | 77 |
| 3 | 3 | 5265 | 5202 | 63 |
| 4 | 1 | 5311 | 5265 | 46 |
| 4 | 2 | 5373 | 5311 | 62 |
| 5 | 1 | 5404 | 5373 | 31 |
| 5 | 2 | 5464 | 5404 | 60 |
| 5 | 3 | 5651 | 5464 | 187 |
| 5 | 4 | 5840 | 5651 | 189 |
| 6 | 1 | 5978 | 5840 | 138 |
| 6 | 2 | 6832 | 5978 | 854 |
| 7 | 1 | 5914 | 2648 | 3266 |
| 7 | 2 | 6083 | 5914 | 169 |
| 7 | 3 | 6332 | 6083 | 249 |
| 8 | 1 | 6362 | 6332 | 30 |
| All |  | 111427 | 100881 | 10546 |
| Turn starts | (2 on) | 37897 | 34070 | 3827 |
