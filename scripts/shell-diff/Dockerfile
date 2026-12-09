# The system the shell is compared with (npm run shell-diff), fixed by digest: Ubuntu 24.04's bash 5.2, GNU coreutils
# 9.4, grep 3.11, sed 4.9, findutils 4.9, diffutils 3.10, mawk 1.3.4 and jq 1.7.1, which says it is 1.7 (run.ts checks
# them), with Node to run the comparison. jq comes from Ubuntu's archive as it was on a fixed date, so a later update
# cannot change it
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS node
FROM ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b
COPY --from=node /usr/local/bin/node /usr/local/bin/
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
RUN apt-get update --snapshot 20261201T000000Z && apt-get install -y --no-install-recommends jq sqlite3 && rm -rf /var/lib/apt/lists/*
