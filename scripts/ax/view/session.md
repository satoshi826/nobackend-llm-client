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
| 1 | 1 | 2321 | 0 | 2321 |
| 1 | 2 | 2434 | 2321 | 113 |
| 1 | 3 | 2603 | 2434 | 169 |
| 1 | 4 | 3378 | 2603 | 775 |
| 2 | 1 | 3516 | 3378 | 138 |
| 2 | 2 | 4370 | 3516 | 854 |
| 2 | 3 | 4660 | 4370 | 290 |
| 3 | 1 | 4838 | 4660 | 178 |
| 3 | 2 | 4915 | 4838 | 77 |
| 3 | 3 | 4978 | 4915 | 63 |
| 4 | 1 | 5024 | 4978 | 46 |
| 4 | 2 | 5086 | 5024 | 62 |
| 5 | 1 | 5117 | 5086 | 31 |
| 5 | 2 | 5177 | 5117 | 60 |
| 5 | 3 | 5364 | 5177 | 187 |
| 5 | 4 | 5553 | 5364 | 189 |
| 6 | 1 | 5691 | 5553 | 138 |
| 6 | 2 | 6545 | 5691 | 854 |
| 7 | 1 | 5627 | 2361 | 3266 |
| 7 | 2 | 5796 | 5627 | 169 |
| 7 | 3 | 6045 | 5796 | 249 |
| 8 | 1 | 6075 | 6045 | 30 |
| All |  | 105113 | 94854 | 10259 |
| Turn starts | (2 on) | 35888 | 32061 | 3827 |
