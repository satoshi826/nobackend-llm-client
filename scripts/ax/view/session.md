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
| 1 | 1 | 2428 | 0 | 2428 |
| 1 | 2 | 2541 | 2428 | 113 |
| 1 | 3 | 2710 | 2541 | 169 |
| 1 | 4 | 3485 | 2710 | 775 |
| 2 | 1 | 3623 | 3485 | 138 |
| 2 | 2 | 4477 | 3623 | 854 |
| 2 | 3 | 4767 | 4477 | 290 |
| 3 | 1 | 4945 | 4767 | 178 |
| 3 | 2 | 5022 | 4945 | 77 |
| 3 | 3 | 5085 | 5022 | 63 |
| 4 | 1 | 5131 | 5085 | 46 |
| 4 | 2 | 5193 | 5131 | 62 |
| 5 | 1 | 5224 | 5193 | 31 |
| 5 | 2 | 5284 | 5224 | 60 |
| 5 | 3 | 5471 | 5284 | 187 |
| 5 | 4 | 5660 | 5471 | 189 |
| 6 | 1 | 5798 | 5660 | 138 |
| 6 | 2 | 6652 | 5798 | 854 |
| 7 | 1 | 5734 | 2468 | 3266 |
| 7 | 2 | 5903 | 5734 | 169 |
| 7 | 3 | 6152 | 5903 | 249 |
| 8 | 1 | 6182 | 6152 | 30 |
| All |  | 107467 | 97101 | 10366 |
| Turn starts | (2 on) | 36637 | 32810 | 3827 |
