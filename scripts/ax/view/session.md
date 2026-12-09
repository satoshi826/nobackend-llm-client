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
| 1 | 1 | 2634 | 0 | 2634 |
| 1 | 2 | 2747 | 2634 | 113 |
| 1 | 3 | 2916 | 2747 | 169 |
| 1 | 4 | 3691 | 2916 | 775 |
| 2 | 1 | 3829 | 3691 | 138 |
| 2 | 2 | 4683 | 3829 | 854 |
| 2 | 3 | 4973 | 4683 | 290 |
| 3 | 1 | 5151 | 4973 | 178 |
| 3 | 2 | 5218 | 5151 | 67 |
| 3 | 3 | 5281 | 5218 | 63 |
| 4 | 1 | 5327 | 5281 | 46 |
| 4 | 2 | 5389 | 5327 | 62 |
| 5 | 1 | 5420 | 5389 | 31 |
| 5 | 2 | 5480 | 5420 | 60 |
| 5 | 3 | 5667 | 5480 | 187 |
| 5 | 4 | 5856 | 5667 | 189 |
| 6 | 1 | 5994 | 5856 | 138 |
| 6 | 2 | 6848 | 5994 | 854 |
| 7 | 1 | 5930 | 2674 | 3256 |
| 7 | 2 | 6099 | 5930 | 169 |
| 7 | 3 | 6348 | 6099 | 249 |
| 8 | 1 | 6378 | 6348 | 30 |
| All |  | 111859 | 101307 | 10552 |
| Turn starts | (2 on) | 38029 | 34212 | 3817 |
