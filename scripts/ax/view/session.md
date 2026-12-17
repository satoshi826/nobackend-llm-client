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
| 1 | 1 | 2900 | 0 | 2900 |
| 1 | 2 | 3013 | 2900 | 113 |
| 1 | 3 | 3182 | 3013 | 169 |
| 1 | 4 | 3957 | 3182 | 775 |
| 2 | 1 | 4095 | 3957 | 138 |
| 2 | 2 | 4949 | 4095 | 854 |
| 2 | 3 | 5239 | 4949 | 290 |
| 3 | 1 | 5417 | 5239 | 178 |
| 3 | 2 | 5494 | 5417 | 77 |
| 3 | 3 | 5557 | 5494 | 63 |
| 4 | 1 | 5603 | 5557 | 46 |
| 4 | 2 | 5665 | 5603 | 62 |
| 5 | 1 | 5696 | 5665 | 31 |
| 5 | 2 | 5756 | 5696 | 60 |
| 5 | 3 | 5943 | 5756 | 187 |
| 5 | 4 | 6132 | 5943 | 189 |
| 6 | 1 | 6270 | 6132 | 138 |
| 6 | 2 | 7124 | 6270 | 854 |
| 7 | 1 | 6206 | 2940 | 3266 |
| 7 | 2 | 6375 | 6206 | 169 |
| 7 | 3 | 6624 | 6375 | 249 |
| 8 | 1 | 6654 | 6624 | 30 |
| All |  | 117851 | 107013 | 10838 |
| Turn starts | (2 on) | 39941 | 36114 | 3827 |
