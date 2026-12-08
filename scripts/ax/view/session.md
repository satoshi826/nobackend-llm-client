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
| 1 | 1 | 2631 | 0 | 2631 |
| 1 | 2 | 2744 | 2631 | 113 |
| 1 | 3 | 2913 | 2744 | 169 |
| 1 | 4 | 3688 | 2913 | 775 |
| 2 | 1 | 3826 | 3688 | 138 |
| 2 | 2 | 4680 | 3826 | 854 |
| 2 | 3 | 4970 | 4680 | 290 |
| 3 | 1 | 5148 | 4970 | 178 |
| 3 | 2 | 5215 | 5148 | 67 |
| 3 | 3 | 5278 | 5215 | 63 |
| 4 | 1 | 5324 | 5278 | 46 |
| 4 | 2 | 5386 | 5324 | 62 |
| 5 | 1 | 5417 | 5386 | 31 |
| 5 | 2 | 5478 | 5417 | 61 |
| 5 | 3 | 5665 | 5478 | 187 |
| 5 | 4 | 5854 | 5665 | 189 |
| 6 | 1 | 5992 | 5854 | 138 |
| 6 | 2 | 6846 | 5992 | 854 |
| 7 | 1 | 5928 | 2671 | 3257 |
| 7 | 2 | 6097 | 5928 | 169 |
| 7 | 3 | 6346 | 6097 | 249 |
| 8 | 1 | 6376 | 6346 | 30 |
| All |  | 111802 | 101251 | 10551 |
| Turn starts | (2 on) | 38011 | 34193 | 3818 |
