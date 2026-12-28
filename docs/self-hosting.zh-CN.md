# 自行部署

[English](self-hosting.md) | [日本語](self-hosting.ja.md) | **简体中文**

本页介绍如何把应用部署到你自己的站点。应用只有静态文件，不需要运行服务器程序。日常使用的站点推荐 Cloudflare Workers。

- [部署到 Cloudflare Workers](#部署到-cloudflare-workers)
- [部署后的检查](#部署后的检查)
- [更换地址时](#更换地址时)
- [其他静态主机（GitHub Pages 等）](#其他静态主机github-pages-等)
- [严格配置](#严格配置)
- [中转服务器](#中转服务器)
- [在构建时添加服务商](#在构建时添加服务商)
- [部署前在自己的设备上检查](#部署前在自己的设备上检查)
- [用源代码核对构建](#用源代码核对构建)

## 部署到 Cloudflare Workers

1. 把本仓库推送到你自己的 GitHub。
2. 在 Cloudflare 中打开 Workers & Pages → Create → **Import a repository**，选择该仓库。
3. 按下表设置项目：

   | 项目 | 设置 |
   |---|---|
   | Project name | 与 `wrangler.jsonc` 中的 `name` 相同（`nobackend-llm-client`） |
   | Build command | 留空。按 `wrangler.jsonc` 的设置构建 |
   | Deploy command | `npx wrangler deploy`（默认值） |
   | 环境变量 | 无。`VITE_*_BASE_URL` 仅用于开发，请不要设置 |

4. 部署完成后，打开 `https://<名称>.<账户>.workers.dev`。之后每次推送到 `main`，站点都会更新。

请**关闭**以下 Cloudflare 功能。它们会向页面添加脚本，而应用的 CSP（限制页面可加载内容的响应头）会阻止这些脚本。

- Web Analytics
- Rocket Loader
- Email Address Obfuscation
- Zaraz

也可以部署到 Cloudflare Pages。构建命令为 `npm run build`，输出目录为 `dist`。

## 部署后的检查

1. 运行以下命令，确认每条命令只显示一行 CSP。如果没有显示，说明主机没有使用 `dist/_headers`。`/vault/` 是保存 API 密钥的密钥保险库页面，其 `connect-src` 中会列出各 LLM 的 API。

   ```bash
   curl -sI https://<你的站点>/ | grep -i content-security-policy
   curl -sI https://<你的站点>/vault/ | grep -i content-security-policy
   ```

2. 打开站点，确认浏览器开发者工具的控制台中没有 CSP 错误。
3. 保存一个设有用量上限的 API 密钥，然后发送一条消息。

## 更换地址时

对话和密钥按打开应用的地址分别保存。从 `workers.dev` 换到自定义域名等情况下，请转移数据。

1. 在原地址打开“设置 → 隐私与数据”，导出备份。
2. 在新地址导入备份。
3. 备份不包含 API 密钥，请重新保存。

## 其他静态主机（GitHub Pages 等）

运行 `npm run build`，然后部署 `dist/`。CSP 也会写入 HTML，因此在不支持 `_headers` 文件的主机上同样有效。不过，在这类主机上会失去以下保护：

- 防止其他网站嵌入页面的设置（`frame-ancestors`）
- `nosniff`、`Referrer-Policy` 和 COOP 响应头
- 处理 PDF 的 Worker 的 CSP

要部署到域名根目录以外的位置，例如 `<用户名>.github.io/<仓库名>/`，请在构建时指定路径：

```bash
VITE_BASE_PATH=/<仓库名>/ npm run build
```

**`<用户名>.github.io` 下的所有站点共享保存的数据。** 你其他仓库的站点上运行的脚本可以读取对话和 API 密钥。请使用只供本应用使用的域名。

## 严格配置

默认情况下，密钥保险库（`/vault/`）和获取页面（`/fetch/`）与应用由同一站点提供。获取页面用于获取网页和文件。在这种配置下，如果应用内运行了恶意脚本（XSS），它可能读取 API 密钥，并把数据发送到任意地址。

把两者放到各自的站点后，恶意脚本既读不到 API 密钥的值，也无法滥用获取页面。但它仍然可以通过密钥保险库使用密钥。无论采用哪种配置，都请使用设有用量上限的密钥。

```bash
# 密钥保险库（部署 dist-vault/）和获取页面（部署 dist-fetch/）
VITE_APP_ORIGIN=https://app.example.com npm run build:vault
VITE_APP_ORIGIN=https://app.example.com npm run build:fetch
# 应用（部署 dist/）
VITE_VAULT_URL=https://vault.example.com/ VITE_FETCH_URL=https://fetch.example.com/ npm run build
```

使用 Cloudflare Pages 时，请创建三个项目，并分别设置构建命令、输出目录和上面的环境变量。

- 三个站点请使用同一自定义域名的子域名。如果组合使用不同的 `*.workers.dev` 或 `*.pages.dev` 站点，浏览器可能会隔离密钥保险库的存储。在 `*.github.io` 上，同一用户的站点无法分开。
- 在应用的预览地址中无法使用密钥保险库。
- 从默认配置切换过来时，需要重新保存 API 密钥。

## 中转服务器

这是一个额外的服务器，让模型可以读取不允许浏览器获取的网站。只有遇到[无法获取的网站](guide.zh-CN.md#无法获取的网站)时才需要。它在你自己的 Cloudflare 账户中运行。

1. 在 `relay/wrangler.jsonc` 的 `ALLOWED_ORIGINS` 中填写应用的源（如 `https://app.example.com`）。采用严格配置时，填写获取页面的源。
2. 部署中转服务器：

   ```bash
   (cd relay && npx wrangler deploy)
   ```

3. 指定中转服务器的地址，构建应用并重新部署。采用严格配置时，`build:fetch` 也要指定相同的值。

   ```bash
   VITE_FETCH_RELAY_URL=https://nobackend-fetch-relay.<账户>.workers.dev npm run build
   ```

   如果由 Cloudflare 构建应用，请在项目的构建变量中设置 `VITE_FETCH_RELAY_URL`，然后重新部署。

中转服务器只连接公开的 https 地址，不保存内容，也不会转发你的 Cookie 和请求头。

**任何人都可以从应用的代码中读到中转服务器的地址。** 被他人使用时，会消耗你的 Workers 配额。每个 IP 地址有每分钟 30 次的限制，但 Cloudflare 并不严格执行。

## 在构建时添加服务商

在 `VITE_CUSTOM_PROVIDERS` 中以 JSON 数组指定 OpenAI 兼容的服务商。密钥的发送目标在构建时固定，因此无法在界面中添加。例外是你自己设备上的服务器，可以[在界面中添加](guide.zh-CN.md#你自己设备上的服务器)。

```bash
VITE_CUSTOM_PROVIDERS='[{"id":"example","label":"Example","baseUrl":"https://llm.example.com/v1"}]' npm run build
```

| 字段 | 含义 |
|---|---|
| `id` | 小写字母、数字和连字符 |
| `label` | 界面中显示的名称。省略时显示 `id` |
| `baseUrl` | https 地址。只有你自己设备上的服务器可以使用 http |
| `keyOptional` | 设为 `true` 时，无需密钥即可使用 |
| `publicModels` | 设为 `true` 时，无需密钥即可获取模型列表 |

服务商的服务器必须允许来自应用站点的连接（CORS）。值有误时，构建会停止。

## 部署前在自己的设备上检查

以下命令会使用与生产环境相同的响应头，在 `http://localhost:4173` 提供应用：

```bash
npm run build
npm run preview:csp
```

要在 Cloudflare 的运行环境中检查，请使用 `npx wrangler dev --local`。

## 用源代码核对构建

用相同的 `VITE_*` 值和 Node.js 22（`.node-version` 中的版本）构建同一个提交，会得到完全相同的文件。因此，你可以用自己读过的源代码核对站点上的文件或他人的构建。

```bash
git checkout <提交>                    # “设置 → 关于”中显示的提交
npm ci
npm run -s build:verify > mine.txt     # 构建 dist/，并列出所有文件的 SHA-256
diff mine.txt theirs.txt               # 与对方用同样方法生成的列表比较
curl -s https://<你的站点>/sw.js | shasum -a 256   # 将站点上的文件与列表中的对应行比较
```

`sw.js` 中有应用的脚本和样式表的名称。文件内容请用同样的方法逐个核对。对于 `lib/` 下的库，`sw.js` 中只有文件夹名称，文件名请查看列表。值与列表不同的文件，不是由该源代码和这些 `VITE_*` 值构建的。

采用严格配置时，请同时构建密钥保险库和获取页面，再用 `node scripts/hashes.mjs dist-vault dist-fetch` 生成列表。

### 与发布版本核对

每个版本标签都会生成一个 GitHub Release，其中包括构建的 zip、所有文件的 SHA-256 列表（`SHA256SUMS`），以及由本仓库构建的证明（attestation）。

构建时未指定任何 `VITE_*` 的站点，可以与发布版本核对。请准备好 [GitHub CLI](https://cli.github.com/)，在空文件夹中运行以下命令。`<标签>` 是“设置 → 关于”中显示的版本前加上 `v`。

```bash
R=satoshi826/nobackend-llm-client; W=$R/.github/workflows/release.yml
gh release download <标签> -R $R
# zip 由本仓库的 <标签> 构建
gh attestation verify nobackend-llm-client-<标签>.zip -R $R --signer-workflow $W --source-ref refs/tags/<标签>
# zip 中的所有文件都与列表一致
unzip -q nobackend-llm-client-<标签>.zip && shasum -a 256 -c SHA256SUMS
# 站点上的文件属于某个发布版本
curl -s https://<你的站点>/sw.js -o sw.js && gh attestation verify sw.js -R $R --signer-workflow $W
```
