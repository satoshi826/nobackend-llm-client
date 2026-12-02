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
| 1 | 1 | 2744 | 0 | 2744 |
| 1 | 2 | 2857 | 2744 | 113 |
| 1 | 3 | 3026 | 2857 | 169 |
| 1 | 4 | 3801 | 3026 | 775 |
| 2 | 1 | 3939 | 3801 | 138 |
| 2 | 2 | 4793 | 3939 | 854 |
| 2 | 3 | 5083 | 4793 | 290 |
| 3 | 1 | 5261 | 5083 | 178 |
| 3 | 2 | 5328 | 5261 | 67 |
| 3 | 3 | 5391 | 5328 | 63 |
| 4 | 1 | 5437 | 5391 | 46 |
| 4 | 2 | 5499 | 5437 | 62 |
| 5 | 1 | 5530 | 5499 | 31 |
| 5 | 2 | 5591 | 5530 | 61 |
| 5 | 3 | 5778 | 5591 | 187 |
| 5 | 4 | 5967 | 5778 | 189 |
| 6 | 1 | 6105 | 5967 | 138 |
| 6 | 2 | 6959 | 6105 | 854 |
| 7 | 1 | 6041 | 2784 | 3257 |
| 7 | 2 | 6210 | 6041 | 169 |
| 7 | 3 | 6459 | 6210 | 249 |
| 8 | 1 | 6489 | 6459 | 30 |
| All |  | 114288 | 103624 | 10664 |
| Turn starts | (2 on) | 38802 | 34984 | 3818 |
