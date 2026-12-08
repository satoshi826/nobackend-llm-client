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
| 1 | 1 | 2735 | 0 | 2735 |
| 1 | 2 | 2848 | 2735 | 113 |
| 1 | 3 | 3017 | 2848 | 169 |
| 1 | 4 | 3792 | 3017 | 775 |
| 2 | 1 | 3930 | 3792 | 138 |
| 2 | 2 | 4784 | 3930 | 854 |
| 2 | 3 | 5074 | 4784 | 290 |
| 3 | 1 | 5252 | 5074 | 178 |
| 3 | 2 | 5319 | 5252 | 67 |
| 3 | 3 | 5382 | 5319 | 63 |
| 4 | 1 | 5428 | 5382 | 46 |
| 4 | 2 | 5490 | 5428 | 62 |
| 5 | 1 | 5521 | 5490 | 31 |
| 5 | 2 | 5582 | 5521 | 61 |
| 5 | 3 | 5769 | 5582 | 187 |
| 5 | 4 | 5958 | 5769 | 189 |
| 6 | 1 | 6096 | 5958 | 138 |
| 6 | 2 | 6950 | 6096 | 854 |
| 7 | 1 | 6032 | 2775 | 3257 |
| 7 | 2 | 6201 | 6032 | 169 |
| 7 | 3 | 6450 | 6201 | 249 |
| 8 | 1 | 6480 | 6450 | 30 |
| All |  | 114090 | 103435 | 10655 |
| Turn starts | (2 on) | 38739 | 34921 | 3818 |
