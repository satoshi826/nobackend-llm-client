# Self-hosting

**English** | [日本語](self-hosting.ja.md) | [简体中文](self-hosting.zh-CN.md)

How to host the app on a site of your own. The app is static files only, so there is no server program to run. For a site you use every day, we recommend Cloudflare Workers.

- [Deploy to Cloudflare Workers](#deploy-to-cloudflare-workers)
- [Verify the deployment](#verify-the-deployment)
- [Moving to another address](#moving-to-another-address)
- [Other static hosts (GitHub Pages and the like)](#other-static-hosts-github-pages-and-the-like)
- [Strict setup](#strict-setup)
- [Relay server](#relay-server)
- [Add providers at build time](#add-providers-at-build-time)
- [Check on your own device before deploying](#check-on-your-own-device-before-deploying)
- [Check a build against its source](#check-a-build-against-its-source)

## Deploy to Cloudflare Workers

1. Push this repository to your own GitHub account.
2. In Cloudflare, open Workers & Pages → Create → **Import a repository** and choose the repository.
3. Set up the project:

   | Field | Value |
   |---|---|
   | Project name | The same as `name` in `wrangler.jsonc` (`nobackend-llm-client`) |
   | Build command | Leave it empty. `wrangler.jsonc` sets the build |
   | Deploy command | `npx wrangler deploy` (the default) |
   | Environment variables | None. Don't set any `VITE_*_BASE_URL`: they are for development only |

4. Once it is deployed, open `https://<name>.<account>.workers.dev`. Every push to `main` after that updates the site.

**Turn off** these Cloudflare features. They add scripts to the pages, which the app's CSP (a header that limits what a page may load) blocks.

- Web Analytics
- Rocket Loader
- Email Address Obfuscation
- Zaraz

Cloudflare Pages works too. The build command is `npm run build` and the output directory is `dist`.

## Verify the deployment

1. Run these commands and check that each prints exactly one CSP line. If one prints nothing, the host isn't using `dist/_headers`. `/vault/` is the key vault, the page that stores API keys, and its `connect-src` lists the LLM APIs.

   ```bash
   curl -sI https://<your-site>/ | grep -i content-security-policy
   curl -sI https://<your-site>/vault/ | grep -i content-security-policy
   ```

2. Open the site and check that the browser's developer console shows no CSP errors.
3. Save an API key with a spending limit, then send a chat message.

## Moving to another address

Conversations and keys are stored separately for each address you open the app at. When you move, for example from `workers.dev` to a custom domain, take your data with you.

1. At the old address, open Settings → Privacy and data and export a backup.
2. At the new address, import the backup.
3. Save your API keys again. Backups don't include them.

## Other static hosts (GitHub Pages and the like)

Run `npm run build` and serve `dist/`. The CSP is also written into the HTML, so it applies even on a host that doesn't support the `_headers` file. On such a host you lose these protections:

- The setting that stops other sites from embedding the pages (`frame-ancestors`)
- The `nosniff`, `Referrer-Policy` and COOP headers
- The CSP of the worker that handles PDFs

To serve the app from somewhere other than the root of a domain, such as `<user>.github.io/<repository>/`, give the path when you build:

```bash
VITE_BASE_PATH=/<repository>/ npm run build
```

**All sites under `<user>.github.io` share their stored data.** Scripts on the sites of your other repositories can read your conversations and API keys. Use a domain that only this app uses.

## Strict setup

By default, the key vault (`/vault/`) and the fetch page (`/fetch/`) are served from the same site as the app. The fetch page is the page that fetches pages and files from the web. In this setup, a malicious script that runs inside the app (XSS) could read your API keys and send data to any address.

If you put the two on sites of their own, a malicious script can neither read the values of your API keys nor misuse the fetch page. It can still use your keys through the key vault, so use keys with a spending limit in either setup.

```bash
# key vault (serve dist-vault/) and fetch page (serve dist-fetch/)
VITE_APP_ORIGIN=https://app.example.com npm run build:vault
VITE_APP_ORIGIN=https://app.example.com npm run build:fetch
# app (serve dist/)
VITE_VAULT_URL=https://vault.example.com/ VITE_FETCH_URL=https://fetch.example.com/ npm run build
```

On Cloudflare Pages, create three projects and give each its build command, output directory and the environment variables above.

- Make the three sites subdomains of one custom domain. If you combine different `*.workers.dev` or `*.pages.dev` sites, the browser may partition the key vault's storage. On `*.github.io`, one user's sites can't be separated.
- The key vault doesn't work from the app's preview addresses.
- If you switch from the default setup, you need to save your API keys again.

## Relay server

An extra server that lets models read sites that don't allow fetching from a browser. Set it up only if you run into [sites that can't be fetched](guide.md#sites-that-cant-be-fetched). It runs on your own Cloudflare account.

1. In `relay/wrangler.jsonc`, set `ALLOWED_ORIGINS` to the app's origin, such as `https://app.example.com`. In the strict setup, use the fetch page's origin.
2. Deploy the relay server:

   ```bash
   (cd relay && npx wrangler deploy)
   ```

3. Build the app with the relay server's address, and deploy it again. In the strict setup, pass the same value to `build:fetch` too.

   ```bash
   VITE_FETCH_RELAY_URL=https://nobackend-fetch-relay.<account>.workers.dev npm run build
   ```

   If Cloudflare builds the app for you, set `VITE_FETCH_RELAY_URL` in the project's build variables and deploy again.

The relay server connects only to public https addresses and stores nothing. It doesn't pass on your cookies or headers.

**Anyone can read the relay server's address in the app's code.** If others use it, it eats into your Workers quota. There is a limit of 30 requests a minute per IP address, but Cloudflare applies it only loosely.

## Add providers at build time

List OpenAI-compatible providers in `VITE_CUSTOM_PROVIDERS` as a JSON array. They can't be added in the app, because the places a key may be sent are fixed at build time. The exception is a server on your own device, which you can [add in the app](guide.md#a-server-on-your-own-device).

```bash
VITE_CUSTOM_PROVIDERS='[{"id":"example","label":"Example","baseUrl":"https://llm.example.com/v1"}]' npm run build
```

| Field | Meaning |
|---|---|
| `id` | Lowercase letters, digits and hyphens |
| `label` | The name shown in the app. `id` is shown if you leave it out |
| `baseUrl` | An https address. http is allowed only for a server on your own device |
| `keyOptional` | `true` if it can be used without a key |
| `publicModels` | `true` if the model list can be fetched without a key |

The provider's server must allow connections from the app's site (CORS). An invalid value stops the build.

## Check on your own device before deploying

This serves the app at `http://localhost:4173` with the same headers as in production:

```bash
npm run build
npm run preview:csp
```

To check in Cloudflare's own runtime, use `npx wrangler dev --local`.

## Check a build against its source

If you build the same commit with the same `VITE_*` values and Node.js 22 (the version in `.node-version`), you get exactly the same files. That lets you check a site's files, or someone else's build, against source you have read.

```bash
git checkout <commit>                  # the commit shown in Settings → About
npm ci
npm run -s build:verify > mine.txt     # builds dist/ and lists the SHA-256 of every file
diff mine.txt theirs.txt               # compares it with a list someone else made the same way
curl -s https://<your-site>/sw.js | shasum -a 256   # a served file, to compare with its line in the list
```

`sw.js` holds the names of the app's scripts and stylesheets. Check the contents of each file in the same way. For the libraries under `lib/`, `sw.js` holds only the folder names, so take the file names from your list. A file whose value differs from the list was not built from that source and those `VITE_*` values.

In the strict setup, build the key vault and the fetch page too, then list their files with `node scripts/hashes.mjs dist-vault dist-fetch`.

### Check against a release

Each version tag gets a GitHub release. It holds the build as a zip, the SHA-256 of every file (`SHA256SUMS`), and proof that this repository built it (an attestation).

A site built without any `VITE_*` values can be checked against a release. You need the [GitHub CLI](https://cli.github.com/). Run these in an empty folder. `<tag>` is the version shown in Settings → About with `v` in front.

```bash
R=satoshi826/nobackend-llm-client; W=$R/.github/workflows/release.yml
gh release download <tag> -R $R
# the zip was built from <tag> of this repository
gh attestation verify nobackend-llm-client-<tag>.zip -R $R --signer-workflow $W --source-ref refs/tags/<tag>
# every file in the zip matches the list
unzip -q nobackend-llm-client-<tag>.zip && shasum -a 256 -c SHA256SUMS
# a served file is part of one of the releases
curl -s https://<your-site>/sw.js -o sw.js && gh attestation verify sw.js -R $R --signer-workflow $W
```
