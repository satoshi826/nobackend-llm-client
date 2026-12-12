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
| 1 | 1 | 2572 | 0 | 2572 |
| 1 | 2 | 2685 | 2572 | 113 |
| 1 | 3 | 2854 | 2685 | 169 |
| 1 | 4 | 3629 | 2854 | 775 |
| 2 | 1 | 3767 | 3629 | 138 |
| 2 | 2 | 4621 | 3767 | 854 |
| 2 | 3 | 4911 | 4621 | 290 |
| 3 | 1 | 5089 | 4911 | 178 |
| 3 | 2 | 5166 | 5089 | 77 |
| 3 | 3 | 5229 | 5166 | 63 |
| 4 | 1 | 5275 | 5229 | 46 |
| 4 | 2 | 5337 | 5275 | 62 |
| 5 | 1 | 5368 | 5337 | 31 |
| 5 | 2 | 5428 | 5368 | 60 |
| 5 | 3 | 5615 | 5428 | 187 |
| 5 | 4 | 5804 | 5615 | 189 |
| 6 | 1 | 5942 | 5804 | 138 |
| 6 | 2 | 6796 | 5942 | 854 |
| 7 | 1 | 5878 | 2612 | 3266 |
| 7 | 2 | 6047 | 5878 | 169 |
| 7 | 3 | 6296 | 6047 | 249 |
| 8 | 1 | 6326 | 6296 | 30 |
| All |  | 110635 | 100125 | 10510 |
| Turn starts | (2 on) | 37645 | 33818 | 3827 |
