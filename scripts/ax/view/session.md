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
| 1 | 1 | 2909 | 0 | 2909 |
| 1 | 2 | 3022 | 2909 | 113 |
| 1 | 3 | 3191 | 3022 | 169 |
| 1 | 4 | 3966 | 3191 | 775 |
| 2 | 1 | 4119 | 3966 | 153 |
| 2 | 2 | 4973 | 4119 | 854 |
| 2 | 3 | 5263 | 4973 | 290 |
| 3 | 1 | 5446 | 5263 | 183 |
| 3 | 2 | 5513 | 5446 | 67 |
| 3 | 3 | 5576 | 5513 | 63 |
| 4 | 1 | 5622 | 5576 | 46 |
| 4 | 2 | 5684 | 5622 | 62 |
| 5 | 1 | 5715 | 5684 | 31 |
| 5 | 2 | 5776 | 5715 | 61 |
| 5 | 3 | 5963 | 5776 | 187 |
| 5 | 4 | 6152 | 5963 | 189 |
| 6 | 1 | 6305 | 6152 | 153 |
| 6 | 2 | 7159 | 6305 | 854 |
| 7 | 1 | 6241 | 2949 | 3292 |
| 7 | 2 | 6410 | 6241 | 169 |
| 7 | 3 | 6659 | 6410 | 249 |
| 8 | 1 | 6689 | 6659 | 30 |
| All |  | 118353 | 107454 | 10899 |
| Turn starts | (2 on) | 40137 | 36249 | 3888 |
