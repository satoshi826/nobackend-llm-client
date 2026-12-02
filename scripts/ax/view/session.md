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
| 1 | 1 | 2990 | 0 | 2990 |
| 1 | 2 | 3103 | 2990 | 113 |
| 1 | 3 | 3272 | 3103 | 169 |
| 1 | 4 | 4047 | 3272 | 775 |
| 2 | 1 | 4200 | 4047 | 153 |
| 2 | 2 | 5054 | 4200 | 854 |
| 2 | 3 | 5344 | 5054 | 290 |
| 3 | 1 | 5527 | 5344 | 183 |
| 3 | 2 | 5594 | 5527 | 67 |
| 3 | 3 | 5657 | 5594 | 63 |
| 4 | 1 | 5703 | 5657 | 46 |
| 4 | 2 | 5765 | 5703 | 62 |
| 5 | 1 | 5796 | 5765 | 31 |
| 5 | 2 | 5857 | 5796 | 61 |
| 5 | 3 | 6044 | 5857 | 187 |
| 5 | 4 | 6233 | 6044 | 189 |
| 6 | 1 | 6386 | 6233 | 153 |
| 6 | 2 | 7240 | 6386 | 854 |
| 7 | 1 | 6322 | 3030 | 3292 |
| 7 | 2 | 6491 | 6322 | 169 |
| 7 | 3 | 6740 | 6491 | 249 |
| 8 | 1 | 6770 | 6740 | 30 |
| All |  | 120135 | 109155 | 10980 |
| Turn starts | (2 on) | 40704 | 36816 | 3888 |
