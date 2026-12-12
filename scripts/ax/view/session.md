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
| 1 | 1 | 2416 | 0 | 2416 |
| 1 | 2 | 2529 | 2416 | 113 |
| 1 | 3 | 2698 | 2529 | 169 |
| 1 | 4 | 3473 | 2698 | 775 |
| 2 | 1 | 3611 | 3473 | 138 |
| 2 | 2 | 4465 | 3611 | 854 |
| 2 | 3 | 4755 | 4465 | 290 |
| 3 | 1 | 4933 | 4755 | 178 |
| 3 | 2 | 5010 | 4933 | 77 |
| 3 | 3 | 5073 | 5010 | 63 |
| 4 | 1 | 5119 | 5073 | 46 |
| 4 | 2 | 5181 | 5119 | 62 |
| 5 | 1 | 5212 | 5181 | 31 |
| 5 | 2 | 5272 | 5212 | 60 |
| 5 | 3 | 5459 | 5272 | 187 |
| 5 | 4 | 5648 | 5459 | 189 |
| 6 | 1 | 5786 | 5648 | 138 |
| 6 | 2 | 6640 | 5786 | 854 |
| 7 | 1 | 5722 | 2456 | 3266 |
| 7 | 2 | 5891 | 5722 | 169 |
| 7 | 3 | 6140 | 5891 | 249 |
| 8 | 1 | 6170 | 6140 | 30 |
| All |  | 107203 | 96849 | 10354 |
| Turn starts | (2 on) | 36553 | 32726 | 3827 |
