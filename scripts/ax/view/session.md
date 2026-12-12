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
| 1 | 1 | 2574 | 0 | 2574 |
| 1 | 2 | 2687 | 2574 | 113 |
| 1 | 3 | 2856 | 2687 | 169 |
| 1 | 4 | 3631 | 2856 | 775 |
| 2 | 1 | 3769 | 3631 | 138 |
| 2 | 2 | 4623 | 3769 | 854 |
| 2 | 3 | 4913 | 4623 | 290 |
| 3 | 1 | 5091 | 4913 | 178 |
| 3 | 2 | 5168 | 5091 | 77 |
| 3 | 3 | 5231 | 5168 | 63 |
| 4 | 1 | 5277 | 5231 | 46 |
| 4 | 2 | 5339 | 5277 | 62 |
| 5 | 1 | 5370 | 5339 | 31 |
| 5 | 2 | 5430 | 5370 | 60 |
| 5 | 3 | 5617 | 5430 | 187 |
| 5 | 4 | 5806 | 5617 | 189 |
| 6 | 1 | 5944 | 5806 | 138 |
| 6 | 2 | 6798 | 5944 | 854 |
| 7 | 1 | 5880 | 2614 | 3266 |
| 7 | 2 | 6049 | 5880 | 169 |
| 7 | 3 | 6298 | 6049 | 249 |
| 8 | 1 | 6328 | 6298 | 30 |
| All |  | 110679 | 100167 | 10512 |
| Turn starts | (2 on) | 37659 | 33832 | 3827 |
