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
| 1 | 1 | 2623 | 0 | 2623 |
| 1 | 2 | 2736 | 2623 | 113 |
| 1 | 3 | 2905 | 2736 | 169 |
| 1 | 4 | 3680 | 2905 | 775 |
| 2 | 1 | 3818 | 3680 | 138 |
| 2 | 2 | 4672 | 3818 | 854 |
| 2 | 3 | 4962 | 4672 | 290 |
| 3 | 1 | 5140 | 4962 | 178 |
| 3 | 2 | 5207 | 5140 | 67 |
| 3 | 3 | 5270 | 5207 | 63 |
| 4 | 1 | 5316 | 5270 | 46 |
| 4 | 2 | 5378 | 5316 | 62 |
| 5 | 1 | 5409 | 5378 | 31 |
| 5 | 2 | 5470 | 5409 | 61 |
| 5 | 3 | 5657 | 5470 | 187 |
| 5 | 4 | 5846 | 5657 | 189 |
| 6 | 1 | 5984 | 5846 | 138 |
| 6 | 2 | 6838 | 5984 | 854 |
| 7 | 1 | 5920 | 2663 | 3257 |
| 7 | 2 | 6089 | 5920 | 169 |
| 7 | 3 | 6338 | 6089 | 249 |
| 8 | 1 | 6368 | 6338 | 30 |
| All |  | 111626 | 101083 | 10543 |
| Turn starts | (2 on) | 37955 | 34137 | 3818 |
