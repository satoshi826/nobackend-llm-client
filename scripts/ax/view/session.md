# Session: editing the sales report

The turns of the scene [long-session](long-session.md), run as the app runs them: the model reads, writes and edits files, runs the folder's script, searches, loads delete_file and deletes a file, and writes a README; before the third turn the user adds a skill. The user's messages, in order:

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
| 1 | 1 | 3288 | 0 | 3288 |
| 1 | 2 | 3401 | 3288 | 113 |
| 1 | 3 | 3570 | 3401 | 169 |
| 1 | 4 | 4345 | 3570 | 775 |
| 2 | 1 | 4498 | 4345 | 153 |
| 2 | 2 | 5352 | 4498 | 854 |
| 2 | 3 | 5642 | 5352 | 290 |
| 3 | 1 | 5825 | 5642 | 183 |
| 3 | 2 | 5892 | 5825 | 67 |
| 3 | 3 | 5964 | 5892 | 72 |
| 4 | 1 | 6010 | 5964 | 46 |
| 4 | 2 | 6198 | 0 | 6198 |
| 4 | 3 | 6260 | 6198 | 62 |
| 5 | 1 | 6385 | 6260 | 125 |
| 5 | 2 | 6491 | 6385 | 106 |
| 5 | 3 | 6678 | 6491 | 187 |
| 5 | 4 | 6867 | 6678 | 189 |
| 6 | 1 | 7012 | 6867 | 145 |
| 6 | 2 | 7866 | 7012 | 854 |
| 7 | 1 | 6927 | 3437 | 3490 |
| 7 | 2 | 7096 | 6927 | 169 |
| 7 | 3 | 7345 | 7096 | 249 |
| 8 | 1 | 7375 | 7345 | 30 |
| All |  | 136287 | 118473 | 17814 |
| Turn starts | (2 on) | 44032 | 39860 | 4172 |
