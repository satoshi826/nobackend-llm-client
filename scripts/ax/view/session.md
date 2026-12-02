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
| 1 | 1 | 2908 | 0 | 2908 |
| 1 | 2 | 3021 | 2908 | 113 |
| 1 | 3 | 3190 | 3021 | 169 |
| 1 | 4 | 3965 | 3190 | 775 |
| 2 | 1 | 4118 | 3965 | 153 |
| 2 | 2 | 4972 | 4118 | 854 |
| 2 | 3 | 5262 | 4972 | 290 |
| 3 | 1 | 5445 | 5262 | 183 |
| 3 | 2 | 5512 | 5445 | 67 |
| 3 | 3 | 5575 | 5512 | 63 |
| 4 | 1 | 5621 | 5575 | 46 |
| 4 | 2 | 5683 | 5621 | 62 |
| 5 | 1 | 5714 | 5683 | 31 |
| 5 | 2 | 5775 | 5714 | 61 |
| 5 | 3 | 5962 | 5775 | 187 |
| 5 | 4 | 6151 | 5962 | 189 |
| 6 | 1 | 6304 | 6151 | 153 |
| 6 | 2 | 7158 | 6304 | 854 |
| 7 | 1 | 6240 | 2948 | 3292 |
| 7 | 2 | 6409 | 6240 | 169 |
| 7 | 3 | 6658 | 6409 | 249 |
| 8 | 1 | 6688 | 6658 | 30 |
| All |  | 118331 | 107433 | 10898 |
| Turn starts | (2 on) | 40130 | 36242 | 3888 |
