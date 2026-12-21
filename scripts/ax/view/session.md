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
| 1 | 1 | 3049 | 0 | 3049 |
| 1 | 2 | 3162 | 3049 | 113 |
| 1 | 3 | 3331 | 3162 | 169 |
| 1 | 4 | 4106 | 3331 | 775 |
| 2 | 1 | 4244 | 4106 | 138 |
| 2 | 2 | 5098 | 4244 | 854 |
| 2 | 3 | 5388 | 5098 | 290 |
| 3 | 1 | 5628 | 5388 | 240 |
| 3 | 2 | 5705 | 5628 | 77 |
| 3 | 3 | 5768 | 5705 | 63 |
| 4 | 1 | 5814 | 5768 | 46 |
| 4 | 2 | 5876 | 5814 | 62 |
| 5 | 1 | 5907 | 5876 | 31 |
| 5 | 2 | 5967 | 5907 | 60 |
| 5 | 3 | 6154 | 5967 | 187 |
| 5 | 4 | 6343 | 6154 | 189 |
| 6 | 1 | 6481 | 6343 | 138 |
| 6 | 2 | 7335 | 6481 | 854 |
| 7 | 1 | 6417 | 3089 | 3328 |
| 7 | 2 | 6586 | 6417 | 169 |
| 7 | 3 | 6835 | 6586 | 249 |
| 8 | 1 | 6865 | 6835 | 30 |
| All |  | 122059 | 110948 | 11111 |
| Turn starts | (2 on) | 41356 | 37405 | 3951 |
