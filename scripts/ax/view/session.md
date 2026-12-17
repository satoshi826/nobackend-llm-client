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
| 1 | 1 | 2962 | 0 | 2962 |
| 1 | 2 | 3075 | 2962 | 113 |
| 1 | 3 | 3244 | 3075 | 169 |
| 1 | 4 | 4019 | 3244 | 775 |
| 2 | 1 | 4157 | 4019 | 138 |
| 2 | 2 | 5011 | 4157 | 854 |
| 2 | 3 | 5301 | 5011 | 290 |
| 3 | 1 | 5541 | 5301 | 240 |
| 3 | 2 | 5618 | 5541 | 77 |
| 3 | 3 | 5681 | 5618 | 63 |
| 4 | 1 | 5727 | 5681 | 46 |
| 4 | 2 | 5789 | 5727 | 62 |
| 5 | 1 | 5820 | 5789 | 31 |
| 5 | 2 | 5880 | 5820 | 60 |
| 5 | 3 | 6067 | 5880 | 187 |
| 5 | 4 | 6256 | 6067 | 189 |
| 6 | 1 | 6394 | 6256 | 138 |
| 6 | 2 | 7248 | 6394 | 854 |
| 7 | 1 | 6330 | 3002 | 3328 |
| 7 | 2 | 6499 | 6330 | 169 |
| 7 | 3 | 6748 | 6499 | 249 |
| 8 | 1 | 6778 | 6748 | 30 |
| All |  | 120145 | 109121 | 11024 |
| Turn starts | (2 on) | 40747 | 36796 | 3951 |
