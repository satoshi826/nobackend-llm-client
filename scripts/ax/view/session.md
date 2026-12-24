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
| 1 | 1 | 3173 | 0 | 3173 |
| 1 | 2 | 3286 | 3173 | 113 |
| 1 | 3 | 3455 | 3286 | 169 |
| 1 | 4 | 4230 | 3455 | 775 |
| 2 | 1 | 4368 | 4230 | 138 |
| 2 | 2 | 5222 | 4368 | 854 |
| 2 | 3 | 5512 | 5222 | 290 |
| 3 | 1 | 5749 | 5512 | 237 |
| 3 | 2 | 5826 | 5749 | 77 |
| 3 | 3 | 5889 | 5826 | 63 |
| 4 | 1 | 5935 | 5889 | 46 |
| 4 | 2 | 5997 | 5935 | 62 |
| 5 | 1 | 6028 | 5997 | 31 |
| 5 | 2 | 6088 | 6028 | 60 |
| 5 | 3 | 6275 | 6088 | 187 |
| 5 | 4 | 6464 | 6275 | 189 |
| 6 | 1 | 6602 | 6464 | 138 |
| 6 | 2 | 7456 | 6602 | 854 |
| 7 | 1 | 6538 | 3213 | 3325 |
| 7 | 2 | 6707 | 6538 | 169 |
| 7 | 3 | 6956 | 6707 | 249 |
| 8 | 1 | 6986 | 6956 | 30 |
| All |  | 124742 | 113513 | 11229 |
| Turn starts | (2 on) | 42206 | 38261 | 3945 |
