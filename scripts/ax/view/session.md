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
| 1 | 1 | 3166 | 0 | 3166 |
| 1 | 2 | 3279 | 3166 | 113 |
| 1 | 3 | 3448 | 3279 | 169 |
| 1 | 4 | 4223 | 3448 | 775 |
| 2 | 1 | 4361 | 4223 | 138 |
| 2 | 2 | 5215 | 4361 | 854 |
| 2 | 3 | 5505 | 5215 | 290 |
| 3 | 1 | 5742 | 5505 | 237 |
| 3 | 2 | 5819 | 5742 | 77 |
| 3 | 3 | 5882 | 5819 | 63 |
| 4 | 1 | 5928 | 5882 | 46 |
| 4 | 2 | 5990 | 5928 | 62 |
| 5 | 1 | 6021 | 5990 | 31 |
| 5 | 2 | 6081 | 6021 | 60 |
| 5 | 3 | 6268 | 6081 | 187 |
| 5 | 4 | 6457 | 6268 | 189 |
| 6 | 1 | 6595 | 6457 | 138 |
| 6 | 2 | 7449 | 6595 | 854 |
| 7 | 1 | 6531 | 3206 | 3325 |
| 7 | 2 | 6700 | 6531 | 169 |
| 7 | 3 | 6949 | 6700 | 249 |
| 8 | 1 | 6979 | 6949 | 30 |
| All |  | 124588 | 113366 | 11222 |
| Turn starts | (2 on) | 42157 | 38212 | 3945 |
