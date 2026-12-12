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
| 1 | 1 | 2703 | 0 | 2703 |
| 1 | 2 | 2816 | 2703 | 113 |
| 1 | 3 | 2985 | 2816 | 169 |
| 1 | 4 | 3760 | 2985 | 775 |
| 2 | 1 | 3898 | 3760 | 138 |
| 2 | 2 | 4752 | 3898 | 854 |
| 2 | 3 | 5042 | 4752 | 290 |
| 3 | 1 | 5220 | 5042 | 178 |
| 3 | 2 | 5297 | 5220 | 77 |
| 3 | 3 | 5360 | 5297 | 63 |
| 4 | 1 | 5406 | 5360 | 46 |
| 4 | 2 | 5468 | 5406 | 62 |
| 5 | 1 | 5499 | 5468 | 31 |
| 5 | 2 | 5559 | 5499 | 60 |
| 5 | 3 | 5746 | 5559 | 187 |
| 5 | 4 | 5935 | 5746 | 189 |
| 6 | 1 | 6073 | 5935 | 138 |
| 6 | 2 | 6927 | 6073 | 854 |
| 7 | 1 | 6009 | 2743 | 3266 |
| 7 | 2 | 6178 | 6009 | 169 |
| 7 | 3 | 6427 | 6178 | 249 |
| 8 | 1 | 6457 | 6427 | 30 |
| All |  | 113517 | 102876 | 10641 |
| Turn starts | (2 on) | 38562 | 34735 | 3827 |
