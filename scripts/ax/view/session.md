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
| 1 | 1 | 2367 | 0 | 2367 |
| 1 | 2 | 2480 | 2367 | 113 |
| 1 | 3 | 2649 | 2480 | 169 |
| 1 | 4 | 3424 | 2649 | 775 |
| 2 | 1 | 3562 | 3424 | 138 |
| 2 | 2 | 4416 | 3562 | 854 |
| 2 | 3 | 4706 | 4416 | 290 |
| 3 | 1 | 4884 | 4706 | 178 |
| 3 | 2 | 4961 | 4884 | 77 |
| 3 | 3 | 5024 | 4961 | 63 |
| 4 | 1 | 5070 | 5024 | 46 |
| 4 | 2 | 5132 | 5070 | 62 |
| 5 | 1 | 5163 | 5132 | 31 |
| 5 | 2 | 5223 | 5163 | 60 |
| 5 | 3 | 5410 | 5223 | 187 |
| 5 | 4 | 5599 | 5410 | 189 |
| 6 | 1 | 5737 | 5599 | 138 |
| 6 | 2 | 6591 | 5737 | 854 |
| 7 | 1 | 5673 | 2407 | 3266 |
| 7 | 2 | 5842 | 5673 | 169 |
| 7 | 3 | 6091 | 5842 | 249 |
| 8 | 1 | 6121 | 6091 | 30 |
| All |  | 106125 | 95820 | 10305 |
| Turn starts | (2 on) | 36210 | 32383 | 3827 |
