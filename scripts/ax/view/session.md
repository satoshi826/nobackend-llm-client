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
| 1 | 1 | 3078 | 0 | 3078 |
| 1 | 2 | 3191 | 3078 | 113 |
| 1 | 3 | 3360 | 3191 | 169 |
| 1 | 4 | 4135 | 3360 | 775 |
| 2 | 1 | 4273 | 4135 | 138 |
| 2 | 2 | 5127 | 4273 | 854 |
| 2 | 3 | 5417 | 5127 | 290 |
| 3 | 1 | 5661 | 5417 | 244 |
| 3 | 2 | 5738 | 5661 | 77 |
| 3 | 3 | 5801 | 5738 | 63 |
| 4 | 1 | 5847 | 5801 | 46 |
| 4 | 2 | 5909 | 5847 | 62 |
| 5 | 1 | 5940 | 5909 | 31 |
| 5 | 2 | 6000 | 5940 | 60 |
| 5 | 3 | 6187 | 6000 | 187 |
| 5 | 4 | 6376 | 6187 | 189 |
| 6 | 1 | 6514 | 6376 | 138 |
| 6 | 2 | 7368 | 6514 | 854 |
| 7 | 1 | 6450 | 3118 | 3332 |
| 7 | 2 | 6619 | 6450 | 169 |
| 7 | 3 | 6868 | 6619 | 249 |
| 8 | 1 | 6898 | 6868 | 30 |
| All |  | 122757 | 111609 | 11148 |
| Turn starts | (2 on) | 41583 | 37624 | 3959 |
