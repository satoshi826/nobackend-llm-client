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
| 1 | 1 | 2536 | 0 | 2536 |
| 1 | 2 | 2649 | 2536 | 113 |
| 1 | 3 | 2818 | 2649 | 169 |
| 1 | 4 | 3593 | 2818 | 775 |
| 2 | 1 | 3731 | 3593 | 138 |
| 2 | 2 | 4585 | 3731 | 854 |
| 2 | 3 | 4875 | 4585 | 290 |
| 3 | 1 | 5053 | 4875 | 178 |
| 3 | 2 | 5130 | 5053 | 77 |
| 3 | 3 | 5193 | 5130 | 63 |
| 4 | 1 | 5239 | 5193 | 46 |
| 4 | 2 | 5301 | 5239 | 62 |
| 5 | 1 | 5332 | 5301 | 31 |
| 5 | 2 | 5392 | 5332 | 60 |
| 5 | 3 | 5579 | 5392 | 187 |
| 5 | 4 | 5768 | 5579 | 189 |
| 6 | 1 | 5906 | 5768 | 138 |
| 6 | 2 | 6760 | 5906 | 854 |
| 7 | 1 | 5842 | 2576 | 3266 |
| 7 | 2 | 6011 | 5842 | 169 |
| 7 | 3 | 6260 | 6011 | 249 |
| 8 | 1 | 6290 | 6260 | 30 |
| All |  | 109843 | 99369 | 10474 |
| Turn starts | (2 on) | 37393 | 33566 | 3827 |
