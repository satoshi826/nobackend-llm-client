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
| 1 | 1 | 2561 | 0 | 2561 |
| 1 | 2 | 2674 | 2561 | 113 |
| 1 | 3 | 2843 | 2674 | 169 |
| 1 | 4 | 3618 | 2843 | 775 |
| 2 | 1 | 3756 | 3618 | 138 |
| 2 | 2 | 4610 | 3756 | 854 |
| 2 | 3 | 4900 | 4610 | 290 |
| 3 | 1 | 5078 | 4900 | 178 |
| 3 | 2 | 5155 | 5078 | 77 |
| 3 | 3 | 5218 | 5155 | 63 |
| 4 | 1 | 5264 | 5218 | 46 |
| 4 | 2 | 5326 | 5264 | 62 |
| 5 | 1 | 5357 | 5326 | 31 |
| 5 | 2 | 5417 | 5357 | 60 |
| 5 | 3 | 5604 | 5417 | 187 |
| 5 | 4 | 5793 | 5604 | 189 |
| 6 | 1 | 5931 | 5793 | 138 |
| 6 | 2 | 6785 | 5931 | 854 |
| 7 | 1 | 5867 | 2601 | 3266 |
| 7 | 2 | 6036 | 5867 | 169 |
| 7 | 3 | 6285 | 6036 | 249 |
| 8 | 1 | 6315 | 6285 | 30 |
| All |  | 110393 | 99894 | 10499 |
| Turn starts | (2 on) | 37568 | 33741 | 3827 |
