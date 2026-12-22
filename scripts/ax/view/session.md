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
| 1 | 1 | 3073 | 0 | 3073 |
| 1 | 2 | 3186 | 3073 | 113 |
| 1 | 3 | 3355 | 3186 | 169 |
| 1 | 4 | 4130 | 3355 | 775 |
| 2 | 1 | 4268 | 4130 | 138 |
| 2 | 2 | 5122 | 4268 | 854 |
| 2 | 3 | 5412 | 5122 | 290 |
| 3 | 1 | 5651 | 5412 | 239 |
| 3 | 2 | 5728 | 5651 | 77 |
| 3 | 3 | 5791 | 5728 | 63 |
| 4 | 1 | 5837 | 5791 | 46 |
| 4 | 2 | 5899 | 5837 | 62 |
| 5 | 1 | 5930 | 5899 | 31 |
| 5 | 2 | 5990 | 5930 | 60 |
| 5 | 3 | 6177 | 5990 | 187 |
| 5 | 4 | 6366 | 6177 | 189 |
| 6 | 1 | 6504 | 6366 | 138 |
| 6 | 2 | 7358 | 6504 | 854 |
| 7 | 1 | 6440 | 3113 | 3327 |
| 7 | 2 | 6609 | 6440 | 169 |
| 7 | 3 | 6858 | 6609 | 249 |
| 8 | 1 | 6888 | 6858 | 30 |
| All |  | 122572 | 111439 | 11133 |
| Turn starts | (2 on) | 41518 | 37569 | 3949 |
