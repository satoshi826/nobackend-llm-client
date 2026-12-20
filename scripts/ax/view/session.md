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
| 1 | 1 | 3028 | 0 | 3028 |
| 1 | 2 | 3141 | 3028 | 113 |
| 1 | 3 | 3310 | 3141 | 169 |
| 1 | 4 | 4085 | 3310 | 775 |
| 2 | 1 | 4223 | 4085 | 138 |
| 2 | 2 | 5077 | 4223 | 854 |
| 2 | 3 | 5367 | 5077 | 290 |
| 3 | 1 | 5607 | 5367 | 240 |
| 3 | 2 | 5684 | 5607 | 77 |
| 3 | 3 | 5747 | 5684 | 63 |
| 4 | 1 | 5793 | 5747 | 46 |
| 4 | 2 | 5855 | 5793 | 62 |
| 5 | 1 | 5886 | 5855 | 31 |
| 5 | 2 | 5946 | 5886 | 60 |
| 5 | 3 | 6133 | 5946 | 187 |
| 5 | 4 | 6322 | 6133 | 189 |
| 6 | 1 | 6460 | 6322 | 138 |
| 6 | 2 | 7314 | 6460 | 854 |
| 7 | 1 | 6396 | 3068 | 3328 |
| 7 | 2 | 6565 | 6396 | 169 |
| 7 | 3 | 6814 | 6565 | 249 |
| 8 | 1 | 6844 | 6814 | 30 |
| All |  | 121597 | 110507 | 11090 |
| Turn starts | (2 on) | 41209 | 37258 | 3951 |
