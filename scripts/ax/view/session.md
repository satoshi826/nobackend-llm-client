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
| 1 | 1 | 2573 | 0 | 2573 |
| 1 | 2 | 2686 | 2573 | 113 |
| 1 | 3 | 2855 | 2686 | 169 |
| 1 | 4 | 3630 | 2855 | 775 |
| 2 | 1 | 3768 | 3630 | 138 |
| 2 | 2 | 4622 | 3768 | 854 |
| 2 | 3 | 4912 | 4622 | 290 |
| 3 | 1 | 5090 | 4912 | 178 |
| 3 | 2 | 5167 | 5090 | 77 |
| 3 | 3 | 5230 | 5167 | 63 |
| 4 | 1 | 5276 | 5230 | 46 |
| 4 | 2 | 5338 | 5276 | 62 |
| 5 | 1 | 5369 | 5338 | 31 |
| 5 | 2 | 5429 | 5369 | 60 |
| 5 | 3 | 5616 | 5429 | 187 |
| 5 | 4 | 5805 | 5616 | 189 |
| 6 | 1 | 5943 | 5805 | 138 |
| 6 | 2 | 6797 | 5943 | 854 |
| 7 | 1 | 5879 | 2613 | 3266 |
| 7 | 2 | 6048 | 5879 | 169 |
| 7 | 3 | 6297 | 6048 | 249 |
| 8 | 1 | 6327 | 6297 | 30 |
| All |  | 110657 | 100146 | 10511 |
| Turn starts | (2 on) | 37652 | 33825 | 3827 |
