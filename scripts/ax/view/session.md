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
| 1 | 1 | 2589 | 0 | 2589 |
| 1 | 2 | 2702 | 2589 | 113 |
| 1 | 3 | 2871 | 2702 | 169 |
| 1 | 4 | 3646 | 2871 | 775 |
| 2 | 1 | 3784 | 3646 | 138 |
| 2 | 2 | 4638 | 3784 | 854 |
| 2 | 3 | 4928 | 4638 | 290 |
| 3 | 1 | 5106 | 4928 | 178 |
| 3 | 2 | 5173 | 5106 | 67 |
| 3 | 3 | 5236 | 5173 | 63 |
| 4 | 1 | 5282 | 5236 | 46 |
| 4 | 2 | 5344 | 5282 | 62 |
| 5 | 1 | 5375 | 5344 | 31 |
| 5 | 2 | 5436 | 5375 | 61 |
| 5 | 3 | 5623 | 5436 | 187 |
| 5 | 4 | 5812 | 5623 | 189 |
| 6 | 1 | 5950 | 5812 | 138 |
| 6 | 2 | 6804 | 5950 | 854 |
| 7 | 1 | 5886 | 2629 | 3257 |
| 7 | 2 | 6055 | 5886 | 169 |
| 7 | 3 | 6304 | 6055 | 249 |
| 8 | 1 | 6334 | 6304 | 30 |
| All |  | 110878 | 100369 | 10509 |
| Turn starts | (2 on) | 37717 | 33899 | 3818 |
