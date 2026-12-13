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
| 1 | 1 | 2790 | 0 | 2790 |
| 1 | 2 | 2903 | 2790 | 113 |
| 1 | 3 | 3072 | 2903 | 169 |
| 1 | 4 | 3847 | 3072 | 775 |
| 2 | 1 | 3985 | 3847 | 138 |
| 2 | 2 | 4839 | 3985 | 854 |
| 2 | 3 | 5129 | 4839 | 290 |
| 3 | 1 | 5307 | 5129 | 178 |
| 3 | 2 | 5384 | 5307 | 77 |
| 3 | 3 | 5447 | 5384 | 63 |
| 4 | 1 | 5493 | 5447 | 46 |
| 4 | 2 | 5555 | 5493 | 62 |
| 5 | 1 | 5586 | 5555 | 31 |
| 5 | 2 | 5646 | 5586 | 60 |
| 5 | 3 | 5833 | 5646 | 187 |
| 5 | 4 | 6022 | 5833 | 189 |
| 6 | 1 | 6160 | 6022 | 138 |
| 6 | 2 | 7014 | 6160 | 854 |
| 7 | 1 | 6096 | 2830 | 3266 |
| 7 | 2 | 6265 | 6096 | 169 |
| 7 | 3 | 6514 | 6265 | 249 |
| 8 | 1 | 6544 | 6514 | 30 |
| All |  | 115431 | 104703 | 10728 |
| Turn starts | (2 on) | 39171 | 35344 | 3827 |
