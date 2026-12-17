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
| 1 | 1 | 2997 | 0 | 2997 |
| 1 | 2 | 3110 | 2997 | 113 |
| 1 | 3 | 3279 | 3110 | 169 |
| 1 | 4 | 4054 | 3279 | 775 |
| 2 | 1 | 4192 | 4054 | 138 |
| 2 | 2 | 5046 | 4192 | 854 |
| 2 | 3 | 5336 | 5046 | 290 |
| 3 | 1 | 5576 | 5336 | 240 |
| 3 | 2 | 5653 | 5576 | 77 |
| 3 | 3 | 5716 | 5653 | 63 |
| 4 | 1 | 5762 | 5716 | 46 |
| 4 | 2 | 5824 | 5762 | 62 |
| 5 | 1 | 5855 | 5824 | 31 |
| 5 | 2 | 5915 | 5855 | 60 |
| 5 | 3 | 6102 | 5915 | 187 |
| 5 | 4 | 6291 | 6102 | 189 |
| 6 | 1 | 6429 | 6291 | 138 |
| 6 | 2 | 7283 | 6429 | 854 |
| 7 | 1 | 6365 | 3037 | 3328 |
| 7 | 2 | 6534 | 6365 | 169 |
| 7 | 3 | 6783 | 6534 | 249 |
| 8 | 1 | 6813 | 6783 | 30 |
| All |  | 120915 | 109856 | 11059 |
| Turn starts | (2 on) | 40992 | 37041 | 3951 |
