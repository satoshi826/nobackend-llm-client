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
| 1 | 1 | 3134 | 0 | 3134 |
| 1 | 2 | 3247 | 3134 | 113 |
| 1 | 3 | 3416 | 3247 | 169 |
| 1 | 4 | 4191 | 3416 | 775 |
| 2 | 1 | 4329 | 4191 | 138 |
| 2 | 2 | 5183 | 4329 | 854 |
| 2 | 3 | 5473 | 5183 | 290 |
| 3 | 1 | 5710 | 5473 | 237 |
| 3 | 2 | 5787 | 5710 | 77 |
| 3 | 3 | 5850 | 5787 | 63 |
| 4 | 1 | 5896 | 5850 | 46 |
| 4 | 2 | 5958 | 5896 | 62 |
| 5 | 1 | 5989 | 5958 | 31 |
| 5 | 2 | 6049 | 5989 | 60 |
| 5 | 3 | 6236 | 6049 | 187 |
| 5 | 4 | 6425 | 6236 | 189 |
| 6 | 1 | 6563 | 6425 | 138 |
| 6 | 2 | 7417 | 6563 | 854 |
| 7 | 1 | 6499 | 3174 | 3325 |
| 7 | 2 | 6668 | 6499 | 169 |
| 7 | 3 | 6917 | 6668 | 249 |
| 8 | 1 | 6947 | 6917 | 30 |
| All |  | 123884 | 112694 | 11190 |
| Turn starts | (2 on) | 41933 | 37988 | 3945 |
