# nobackend-llm-client

[English](README.md) | [日本語](README.ja.md) | **简体中文**

> 使用你自己的 API 密钥，无需后端，完全在浏览器中运行的 LLM 聊天客户端。

这是一个不需要服务器、不保留日志的 LLM 聊天客户端。它面向这样的人：想使用审查较少的模型或开放权重模型，但不想把对话留在 SaaS 产品里，也不想自己运维服务器或在本地运行模型。

- **无后端**: 只有静态文件。浏览器用你的密钥直接连接模型提供商的 API。没有账号、没有统计分析、没有第三方脚本。
- **数据只在本地**: 对话和设置只保存在浏览器中（IndexedDB）。
- **浏览器本身就是沙盒**: 模型编写的代码和页面在浏览器的隔离框架中运行，无法访问你的 API 密钥、对话或电脑。无需安装任何东西，它们能访问网络上的哪些地址由你决定（设置 → 运行代码）。

界面支持日语、英语和简体中文（自动跟随浏览器，或在"设置 → 显示"中选择）。设计原则与规则见 [docs/principles.md](docs/principles.md)（英文）。

安全设计保护什么、在哪里止步，见 [docs/security.md](docs/security.md)（英文）。

## 功能

- **提供商**: Venice、OpenRouter、Anthropic、Google Gemini、OpenAI、DeepSeek、Groq、NanoGPT、DeepInfra、Cerebras、Novita、Chutes、Together，以及在设置中指定的你自己设备上的服务器（如 Ollama、LM Studio）和在构建时添加的 OpenAI 兼容端点。没有哪个提供商被特殊对待，首次启动时由你选择使用哪个。
- **模型列表**: 书签（跨提供方标星的模型）、排序（推荐 / 最新 / 名称 / 价格 / 上下文长度）和筛选（private / 思考 / 图像 / 搜索 / 免费），并显示价格、能力、发布日期和特价的结束时间，以及每个模型的详情（知识截止时间、提供方的说明）。
- **聊天**: 流式输出、显示推理过程、Markdown 和代码高亮、对话树（重新生成、编辑、换模型重新生成），以及从不保存的临时对话（在发送第一条消息前，于聊天顶部切换）。回答失败时会说明发生了什么、该怎么做，应用能做的操作以按钮给出（打开连接与密钥、充值、压缩对话、重新生成、用其他模型重新生成）。回答生成期间发送的消息不会中断回答，而是在下一个停顿处（所调用的工具完成时，或回答结束时）发送，随后按它继续回答；在那之前可以放回输入框，也可以停止回答并立即发送。回答被停止或失败时，消息留在输入框中，不会发送。应用在后台时，回答结束或工具等待批准会计入已安装应用的角标，开启后还会显示通知（设置 → 对话）；由于没有推送服务器，仅在应用开着时有效。
- **沙箱**: HTML 和 SVG 文件以页面形式显示，html / svg / js / python 代码块和文件夹中的 .js / .py 文件带有“运行”按钮（代码在下述 shell 中、在对话的工作文件夹或文件所在的文件夹中运行，更改会被保存），聊天模型可以在 shell 中运行代码，用于精确计算、处理对话的文件和运行技能的脚本（运行前确认）：用 `node` 像 Node 一样运行 JavaScript（内置模块、`node --test` 和 `node --check`），用 `python3` 运行 Python（Pyodide；首次运行时会询问你，并安装到此浏览器中，约 13 MB，可在 设置 → 运行代码 中移除；numpy、pandas、matplotlib 等软件包在首次 import 时从其 CDN 加载，openpyxl、xlsxwriter、python-docx、python-pptx、pypdf、seaborn、tabulate 随应用一同提供，之后都与 Python 一起保存）。写入的文件保存在工作文件夹中。`curl` 也通过同一网络发送请求，并像 `fetch_file` 一样确认（只询问不在列表中的网站）。可以在 设置 → 运行代码 中分别关闭模型可用的 JavaScript 和 Python，“运行”按钮仍可运行两者。这些都在无法访问应用的隔离框架中运行，页面和代码可以连接网络（默认可连接库的 CDN，以及在询问时你允许的网站，询问时也可以选择“允许所有网站”；可在 设置 → 运行代码 中改为不经询问连接任何 https 地址，或完全不连接）。
- **文件**: 让模型"整理成报告"，它会把文档（Markdown、CSV 等）保存到"文件"标签页；长文档分段写入；每个文件保留最近的几个版本（默认 3 个，可在 设置 → 文件 中更改），可以撤销修改。对话的文件放在工作文件夹中（随第一个文件创建，由模型命名），模型只能读写其中的文件（以及 `/attachments/` 中对话的其他文件（附加的或在对话中生成的，只读）和 `/skills/<名称>/` 中的技能文件夹），文件用绝对路径（`/user/<文件夹>/…`）或相对于该文件夹的路径指定，所用工具与编程智能体相同（按模式列出、搜索行、带行号读取、写入、替换、追加、移动和删除；删除会询问，直到你选择“始终允许”或在 设置 → 文件 中关闭确认），还能打开自己制作的页面查看错误和显示的内容并加以修正（preview_page，可用电脑或手机大小的视图；能查看图像的模型还可以看页面的截图，截图由沙箱根据页面元素绘制），这些错误也会在预览上方显示数量，点击即可查看列表。没有工作文件夹的对话可以在页眉中选择已有的文件夹或新建文件夹作为工作文件夹（选定后不能更改）；"文件"标签页中的文件夹会列出在其中工作的对话，也可以从那里开始新对话。文件名可以包含文件夹（`site/css/style.css`），HTML 页面预览时可以加载同一站点（页面上方最近的含 index.html 的文件夹）中的文件（CSS、JavaScript 模块、图像）；页面的 localStorage 保存在站点的 localStorage.json 中，重新打开后仍在（删除该文件即可重置页面数据）。"文件"标签页是一个文件管理器（按文件夹、类型或对话浏览，新建文件夹、重命名、通过菜单或拖到文件夹上移动、连同内容删除文件夹、每个项目的菜单和右键，卡片/列表视图、排序、按内容搜索、按类型和对话浏览、多选、拖放导入）。删除的文件（无论是你删除的还是模型删除的）会在“最近删除”中保留 30 天，期间可以恢复。任何类型的文件都会原样保存（PDF、压缩包、其他应用的文档等），列在“其他文件”中，可以下载；PDF 显示其页面（由 pdf.js 绘制）或文字，SVG 以页面形式打开。可以从设备或已保存的文件中附加文件（文本、CSV 和代码以正文发送；图像以图像形式发给能查看图像的模型（缩小到长边不超过 1568 px，read_file 读取的图像也一样）；PDF 发给能读取 PDF 的服务商（Anthropic、Gemini、OpenAI、OpenRouter）时作为文档，否则发给能查看图像的模型时作为页面图像，都不行时作为文字（在浏览器内提取）；其他文件则把路径、类型和大小发给模型的工具。已发送的图像会随对话一起再次发送，直到对话被压缩），也可以拖放或粘贴到输入框。支持查看、编辑、下载和打印（保存为 PDF）。在 Chrome 和 Edge 中，文件可以保存在你选择的文件夹中，而不是浏览器里（设置 → 文件）：文件原样保存在其中，其他应用也能打开，浏览器删除数据时也会保留；对话、技能和设置的副本也保存在该文件夹中，因此可以从中全部恢复。
- **图像生成**（Venice、OpenAI、Gemini、OpenRouter、NanoGPT、DeepInfra、Together；按指令编辑支持 Gemini、NanoGPT、OpenAI、OpenRouter、Venice；放大和去除背景仅限 Venice）: 输入框的图像模式，设置其中任一密钥后显示（模型、宽高比、分辨率、1–4 张、风格、反向提示词、种子），“用相同种子再来一次”，以及在图像查看器中编辑、放大、去除背景和“生成视频”。对用 Danbooru 标签写提示词的模型（动漫类模型）：输入时的标签建议（来自应用内置的标签列表）、该模型系列推荐的质量标签和反向提示词，以及模型的提示词长度上限。还有可选的让聊天模型生成图像的工具。图像保存在本地，与视频一起列在“文件”标签页的“图像和视频”中。
- **视频生成**（Venice、OpenRouter、Gemini）: 输入框的视频模式，设置其中任一密钥后显示（模型、时长、分辨率、宽高比、声音、首帧；可从图像生成动起来的视频，图像上有“生成视频”）。发送前显示价格。生成会在服务端持续数分钟，重新加载页面后也能继续等待（Venice、OpenRouter），也可以停止等待、之后再次等待。视频与图像一起保存。
- **回复建议**: 在最新回答下方给出几条简短的后续回复，点击即可填入输入框。数量、参考最近几轮对话以及使用的模型都可以设置。
- **网络**: 用提供商内置的搜索（Anthropic、Gemini、Groq、OpenRouter、Venice）或 Tavily 工具搜索；模型用 `fetch_url` 读取网页（HTML、文本、PDF），由另一次调用只提取所需内容后再交给模型（与 Claude Code 的 WebFetch 相同的方式）；用 `fetch_file` 导入文件。所有获取都在获取页面中确认，并可记住你允许的网站。设置 → 网页中的一个开关即可关闭模型对网络的使用（搜索、获取、`curl` 以及模型运行的代码的网络）；你打开的页面和自己的运行仍使用沙箱的网络。
- **技能（Skills）**: 兼容 SKILL.md 的操作说明。模型只在需要时才读取正文，你也可以用 `/名称` 手动指定。模型的文件工具把每个技能当作文件夹 `/skills/<名称>/`（SKILL.md 及其文件），每次写入都会询问你（没有“始终允许”）。在对话中让它"把这个做成技能"，模型会写出技能，每次写入经你批准后保存。
- **长对话**: 对话压缩（手动或自动）、提示缓存、上下文长度保护。
- **用量**: 显示费用和 token 数的趋势，以及按模型、提供商、用途和对话的明细，记录只保存在本浏览器中。可查看 DeepSeek、NanoGPT、OpenRouter（此密钥额度的剩余）和 Venice 的余额。
- **数据**: 全文搜索、备份与导入（JSON，包含非文本文件时为 zip）、存储用量及其明细、持久存储（有需要保留的数据时向浏览器申请）及安装应用的建议（安装后浏览器会保留数据）、清除全部数据。从备份恢复的对话在输入密钥之前就能阅读，只在发送时才要求密钥。同一时间只有一个标签页使用数据，其他标签页会等待，直到你选择在那里使用。
- **应用**: 访问一次后即可离线启动的 PWA；安装后可接收其他应用分享的内容（文本、链接和文件，放入新对话的输入框，不会自动发送；Chromium 系浏览器），提供“新对话”和“文件”快捷方式，再次打开时回到已打开的窗口；深色主题、返回操作会关闭已打开的内容并回到对话列表的移动端布局，以及更新检查（新版本会先告知，重新加载时才切换）。
- **开发者**: 可以查看每条回复发送给服务商的请求（JSON）（设置 → 关于 →“显示已发送的请求”）。在设置 → 关于中还可以复制用于报告问题的诊断信息（不含密钥、对话正文、文件名或 URL）。

## 快速开始

```bash
npm install
npm run dev         # http://localhost:5173
npm test            # 单元测试（Vitest）
npm run test:changed # 只运行自 main 以来的更改所涉及的单元测试
npm run typecheck   # TypeScript
npm run lint        # oxlint
npm run lint:deps   # 各层之间的 import 是否单向（docs/principles.md §5）
npm run shell-diff  # 将 shell 与 bash、GNU coreutils 对比（在 Ubuntu 24.04 容器中运行，需要 Docker；不在 npm test 中）
npm run e2e         # 用生产构建和模拟服务器测试用户流程（首次需 npx playwright install chromium）
npm run perf        # 比较两个版本的 UI 性能（scripts/perf/README.md）
npm run tags:update # 用存档中最新的列表重建内置的 Danbooru 标签列表（手动运行，构建时不运行）
```

只要出现 CSP 违规、控制台错误、对应用和模拟服务器以外的源的请求，或新的严重无障碍问题（axe-core，WCAG 2.1 AA，仅在 Chromium 中检查），`npm run e2e` 就会失败。`npm run e2e -- --flows chat,backup` 只运行部分流程，`npm run e2e -- --changed` 只运行自 main 以来的更改所涉及的流程（并列出省略的流程）。CI 会运行全部流程。

### 不用真实 API 试用（模拟服务器）

```bash
npm run mock      # 兼容 Venice / Anthropic / Gemini / OpenRouter / OpenAI / Together / Tavily / Jina Reader / models.dev 的模拟服务器（:8787）
VITE_VENICE_BASE_URL=http://localhost:8787/api/v1 \
VITE_ANTHROPIC_BASE_URL=http://localhost:8787/anthropic/v1 \
VITE_TAVILY_BASE_URL=http://localhost:8787/tavily \
VITE_JINA_BASE_URL=http://localhost:8787/jina \
VITE_MODELS_DEV_BASE_URL=http://localhost:8787/models-dev \
npm run dev
```

**模拟密钥**: Venice 用 `mock-key`，Anthropic 用 `mock-ant`，Tavily 用 `tvly-mock`。Gemini（`mock-gem`）、OpenRouter（`mock-or`，模型列表、余额、图像、视频，以及只做简短回答的聊天；聊天的用量会报告提示缓存读取和写入的部分，Mock Claude 与 Claude 一样只缓存请求标记的部分）和 OpenAI（`mock-oai`）通过 `VITE_GEMINI_BASE_URL=http://localhost:8787/gemini/v1beta`、`VITE_OPENROUTER_BASE_URL=http://localhost:8787/openrouter/api/v1`、`VITE_OPENAI_BASE_URL=http://localhost:8787/openai/v1` 使用，Together（`mock-tg`）通过 `VITE_TOGETHER_BASE_URL=http://localhost:8787/together/v1` 使用。Anthropic 的 Claude Mock 5 默认思考，Claude Mock 4.6 只在被要求时思考；二者都像真实列表一样列出思考量和思考类型，拒绝（400）模型不支持的值，回答中会注明请求的思考类型和思考量。OpenAI 提供 GPT-6 模型（gpt-6-sol 接受 `none`，gpt-6.2-sol 拒绝）和 GPT Image 2、2.6；Together 提供一个可关闭思考的聊天模型和两个 FLUX 图像模型。OpenAI 的聊天通过 Responses API 回答，会拒绝（400）会被存储的请求、送回的推理中不是它给出的加密内容，以及工具调用后继续的回合中缺少引出这些调用的推理。只有在请求时才返回推理摘要，`未认证` 会像未验证的组织一样拒绝摘要，`道具` 会在一次响应中发出两个调用，每个回答都会说明所请求的推理强度和摘要，以及送回的推理项数量。各模拟服务都会拒绝模型不支持的画质、尺寸、图像选项，以及 OpenRouter 视频的尾帧、种子和 Veo 的反向提示词（开启零数据保留的视频也会被拒绝）。模拟服务器也提供 Venice、OpenAI、Gemini 和 OpenRouter 的图像模型并生成 PNG，并受理三个视频 API 的生成（查询几次后返回一段短视频）：图像或视频提示词包含 `違反` 时返回内容政策拒绝（Venice 附带改写建议），图像提示词包含 `ぼかし` 时返回模糊处理的结果；对聊天模型说“絵を描いて”（图像工具开启时）会以 `path: assets/cat.png` 调用 `generate_image`，在没有工作文件夹的对话中接着说“絵をページに入れて”会用 `move_file` 按 ID 把该图像移入工作文件夹，并写出显示它的页面；附加图像后说“この写真をイラストにして”，会把该图像放进 `reference_images` 调用 `generate_image`（需先在图像模式中附加图像，选好可使用参考图像的图像模型，例如 Mock Image Edit）；说“スクリプトを書いて”会写出带语法错误的脚本，说“スクリプトを直して”会用 `edit_file` 修正它（文件工具开启时）。

**本地服务器**: 模拟服务器还可充当 Ollama（`http://localhost:8787/ollama/v1`）、LM Studio（`/lmstudio/v1`，模型以较短的上下文加载，输入超出时返回与它相同的错误）和拒绝工具的 vLLM（`/local/v1`），供 **本地** 连接的地址使用。密钥（如果设置）为 `mock-local`。

消息中的**关键词**会改变模拟服务器的行为:

- 通用: `思考` / `think`、`コード`、`長文`、`エラー`、`残高`、`画像`、`xss`、`盗用`。`#call <工具名> <JSON>` 会用这些参数调用该工具，并以结果的开头作答
- 失败（Venice、Anthropic、Gemini、OpenAI 的模拟服务，各按其 API 的格式返回）: `#err:auth`、`#err:balance`、`#err:rate`、`#err:model`、`#err:context`、`#err:policy`、`#err:overloaded`、`#err:server`、`#err:timeout`、`#err:network`（断开连接）、`#err:stream`（回答中途出错）
- 工具方式的网页搜索: `検索`、`読んで`（搜索之后）。直接读取网页: `ページを読んで`
- 内置搜索（Anthropic 和 Gemini 的模拟）: `検索` / `天気`；再加上 `一時停止` 时，Anthropic 的模拟会在搜索后暂停这一轮（`pause_turn`）
- 技能: `スキル` 会读取列表中的第一个技能
- 使用 skill-creator 的对话: `作って` / `直して` 会调用 write_file 写入 `/skills/mock-notes/SKILL.md`；`スクリプト付きのスキルを作って` 会写入 `/skills/form-filler/SKILL.md` 及其 `scripts/fill.js`，并用 bash 中的 node 运行
- 文件: `レポートにまとめて` 会调用 write_file；对话中有文件时，`追記して` / `結論を直して` / `全部読んで` 会调用 append_file / edit_file / read_file
- 沙箱: `実行できる例` 会返回可运行的 JS、Python 和 HTML 代码块，`計算して` 会在 bash 中运行 node -e，`ページを作って` 会创建 HTML 页面及其加载的脚本，`ゲームを作って` 会写一个统计动画帧数的页面并用 preview_page 试运行；在 Mock Anonymized Frontier（能查看图像）中，`ページの見た目を確かめて` 会带截图试运行页面，并回答收到的图像大小

### 在终端中使用 (nbl)

```bash
npm run build:cli          # 将 CLI 的页面生成到 cli/web/（首次及每次更新后）
alias nbl="$PWD/cli/main.ts"
nbl keys                   # 打开在密钥保险库中设置 API 密钥的窗口
cd ~/my-project && nbl "这个项目是做什么的？"
nbl -c                     # 继续该文件夹中的上一个对话（可连续输入）
git diff | nbl "审查这次更改"   # 通过管道传入的内容会加在消息之后
nbl allowed                # 列出并撤销在该文件夹中始终允许的内容
```

`nbl` 在使用独立配置文件的 Google Chrome 中运行没有界面的应用（macOS 和 Linux）。模型会读写运行 `nbl` 的文件夹中的文件：`nbl` 会逐一显示更改并在执行前询问，删除的文件会移到 `nbl` 自己的回收站。模型看不到链接、以 `.` 开头的文件夹、`node_modules`，以及通常包含密码或密钥的文件（如 `.env`）。对话、设置和始终允许的内容按文件夹保存。`npm run e2e:cli` 针对模拟服务器完整运行一遍。

### 用生产环境的响应头检查

```bash
npm run build
npm run preview:csp                              # 应用 dist/_headers，在 :4173 提供 dist/
npx wrangler dev --local                         # 或用 Cloudflare 的本地运行环境
```

## 部署（通过 GitHub 部署到 Cloudflare Workers）

应用作为只提供静态文件的 Worker 运行（`wrangler.jsonc`，没有 Worker 代码）。密钥保管库（`/vault/`）和获取页面（`/fetch/`）也由同一站点提供。

1. 把本仓库推送到 GitHub。
2. 在 Cloudflare 控制台打开 Workers & Pages → Create → **Import a repository**，选择该仓库。
3. 配置项目:
   - **Project name**: 与 `wrangler.jsonc` 中的 `name`（`nobackend-llm-client`）相同。
   - **Build command**: 留空。部署时 `wrangler.jsonc` 会构建应用（`vite build`）；`npm run build` 的检查和测试由 CI 执行。
   - **Deploy command**: `npx wrangler deploy`（默认值）。
   - **环境变量**: 不需要。Node 22 由 `.node-version` 指定。**不要**设置任何 `VITE_*_BASE_URL`，它们仅用于模拟服务器。
4. 之后每次推送到 `main`，都会部署到 `https://<名称>.<账户>.workers.dev`。

**请关闭以下 Cloudflare 功能**: Web Analytics、Rocket Loader、Email Address Obfuscation、Zaraz。它们会注入脚本，会被 CSP 拦截，也违背"无第三方脚本"的原则。

**验证**: 每个页面都应只有一个 CSP，保管库页面应带有保管库专用的 CSP（其 `connect-src` 列出各 LLM API）。

```bash
curl -sI https://<你的站点>/ | grep -i content-security-policy
curl -sI https://<你的站点>/vault/ | grep -i content-security-policy
```

然后打开站点，确认开发者工具控制台中没有 CSP 错误。再用设有用量上限的密钥完整试一遍：保存密钥 → 聊天。

也可以用 Cloudflare Pages 部署（构建命令 `npm run build`，输出目录 `dist`），`_headers` 的效果相同。

**数据按源（origin）分开保存**: 对话和密钥属于你访问的那个 URL。迁移时（从本地试用版到正式站点、从 `workers.dev` 到自定义域名等），请先在"设置 → 隐私与数据"中导出备份，再到新站点导入。密钥需要重新输入。

### 用源代码核对构建

构建是可复现的：同一个提交，用相同的 `VITE_*` 变量和 `.node-version` 中的 Node 版本构建，得到逐字节相同的文件（设置 → 关于 中的时间是提交时间，而不是构建时间）。要用自己读过的源代码核对某个部署或别人的构建：

```bash
git checkout <提交>                    # 设置 → 关于 中显示
npm ci
npm run -s build:verify > mine.txt     # 构建 dist/ 并输出其中每个文件的 SHA-256
diff mine.txt theirs.txt               # 对方用同样方法生成的列表
curl -s https://<站点>/sw.js | shasum -a 256   # 用列表中的行核对已部署的文件（sw.js 列出了所有脚本和样式表）
```

严格配置下，另外两个构建也同样处理：`node scripts/hashes.mjs dist-vault dist-fetch`。

**发布版本**: 每个版本标签都由 `.github/workflows/release.yml` 生成一个 GitHub Release，其中包括：构建的 zip、`SHA256SUMS`（即该标签下 `npm run -s build:verify` 输出的列表，可用 `diff mine.txt SHA256SUMS` 与自己的构建比较），以及 zip 和其中每个文件的构建来源证明（attestation）。要核对一个发布版本，以及原样提供它的站点（不带 `VITE_*` 变量构建）：

```bash
R=satoshi826/nobackend-llm-client; W=$R/.github/workflows/release.yml
gh release download <标签> -R $R
gh attestation verify nobackend-llm-client-<标签>.zip -R $R --signer-workflow $W --source-ref refs/tags/<标签>   # 由本仓库的发布 workflow 从 <标签> 构建
unzip -q nobackend-llm-client-<标签>.zip && shasum -a 256 -c SHA256SUMS   # dist/ 中每个文件都与列表一致
curl -s https://<站点>/sw.js -o sw.js && gh attestation verify sw.js -R $R --signer-workflow $W   # 站点提供的文件属于某个发布版本
```

### 严格配置：把保管库和获取页面放在独立的源上

默认情况下，密钥保管库（`/vault/`）和获取页面（`/fetch/`）与应用同源提供，放在任何主机上都能用。其局限是：万一应用内运行了脚本（XSS），它可以向保管库索取密钥，也可以借获取页面把数据发往任意地址。两者都放在独立的源上后，这样的脚本什么也做不了。

```bash
# 保管库站点（部署 dist-vault/）和获取页面站点（部署 dist-fetch/）
VITE_APP_ORIGIN=https://app.example.com npm run build:vault
VITE_APP_ORIGIN=https://app.example.com npm run build:fetch
# 应用站点：两个源会加入 frame-src，且不再构建 /vault/ 和 /fetch/
VITE_VAULT_URL=https://vault.example.com/ VITE_FETCH_URL=https://fetch.example.com/ npm run build
```

请使用同一自定义域名下的子域名（三个 Workers 或 Pages 站点，免费）。两个不同的 `*.workers.dev` / `*.pages.dev` 站点被视为不同站点，保管库的存储可能被分区；`*.github.io` 的页面则全部同源。应用的预览部署无法嵌入独立的保管库。密钥需要在新的保管库中重新输入。

### 其他静态主机（GitHub Pages 等）

`npm run build` 会把每个页面的 CSP 同时写入 `_headers` 和 HTML，因此不读取 `_headers` 的主机（GitHub Pages）也会执行 CSP。但 `<meta>` 形式的 CSP 写不了的内容会失去：`frame-ancestors`（其他网站可以嵌入这些页面）、其他响应头（`nosniff`、`Referrer-Policy`、COOP），以及 PDF Worker 的 CSP（`<meta>` 形式的 CSP 不作用于 Worker）。日常使用推荐 Cloudflare。

默认从域名根目录提供（名为 `<用户名>.github.io` 的仓库，或自定义域名）。要放在 `<用户名>.github.io/<仓库名>/` 这样的路径下时，构建时指定该路径：

```bash
VITE_BASE_PATH=/<仓库名>/ npm run build
```

各页面（`fetch/`、`vault/`、`sandbox/`）、Service Worker 和资源都会位于该路径下。`<用户名>.github.io` 下的所有站点同源：你其他仓库站点上的脚本可以读取应用保存的内容（对话、保管库中的密钥）。最好使用应用专用的域名。

### 读取网页、从网络导入文件

模型接触网络的方式有两种，都由独立的获取页面（`/fetch/`，有自己的 CSP）先显示地址并征求确认；可以对某个网站或所有网站选择“不再询问”，读取网页和获取文件分别记住（保存在获取页面的存储中，可在 设置 → 网页 →“获取页面设置”中移除）。之后这些网站的任何地址都会不经确认获取，无论模型在其中放了什么（包括对话内容）（docs/security.md §4）。重定向到其他网站时会再次询问。应用本身既不连接任意地址，也不连接 Jina Reader。沙箱中的代码和页面不属于应用本身：网络开启时（设置 → 运行代码），它们不经获取页面直接连接网络；只有在有中转服务器且被网站拒绝时才经由获取页面（见下文）。获取页面依次尝试：直接获取 → 中转服务器（已设置时）→ Jina Reader（仅限读取）。

- **读取**（`fetch_url`，同时给出想从网页了解的内容）: 在应用内把网页（HTML、文本或 PDF）转为正文，由一次不带工具的独立调用根据正文回答请求。对话模型只收到这个回答，因此网页中植入的指令不容易产生影响。读取所用的模型与对话相同，或在 设置 → 网页 的“用于读取网页的模型”中选择。无法直接获取的网页经由中转服务器（见下文）；仍无法获取的网页，以及 HTML 中几乎没有正文（可见文字不足约 400 字）的网页（由脚本绘制），经由 Jina Reader（`r.jina.ai`）读取。
- **导入**（`fetch_file`）: 把任何类型的文件原样保存到“文件”标签（最大 20 MB）。文本、CSV、HTML、代码和 PDF 是模型可以读取的文件；图像显示给你；其他文件为你保存。需要处理网页的 HTML（例如写爬虫）时，可以保存后让模型读取，或在 shell 中（`python3`、`node`）用代码试运行。

Jina Reader 无需密钥即可使用（每个 IP 地址每分钟最多 20 次）。想提高上限时，可以在获取页面设置中填写 API 密钥（可选）。该密钥保存在获取页面的存储中，只随发往 Jina Reader 的请求发送，不包含在备份中。

浏览器只能从允许跨源读取的网站获取（CORS）：文件和图像的分发站点（GitHub raw 文件、Wikimedia、许多 CDN）通常允许，普通网页通常不允许。对于这些网站，可以部署自己的中转服务器（可选），沙箱中的页面和代码也会用到它：

```bash
# 在自己的 Cloudflare 上部署中转（relay/worker.js）；在 relay/wrangler.jsonc 的 ALLOWED_ORIGINS 中填写获取页面的源（与应用同站时即应用的源）
cd relay && npx wrangler deploy
# 应用：告诉获取页面中转的位置
VITE_FETCH_RELAY_URL=https://nobackend-fetch-relay.<账户>.workers.dev npm run build
# 获取页面放在独立源时，build:fetch 和应用的 build 都要传入相同的值（应用在 设置 → 网页 中显示它）
```

中转只连接公开的 https 地址，不转发你的请求头或 Cookie，不保存任何内容，只响应允许的源，自己不跟随重定向（把目标告诉获取页面，离开该网站时由获取页面询问），并向 Cloudflare 指定每个 IP 每分钟最多 30 次请求（源可以被脚本伪造，中转的地址也能从应用代码中读到）。不过 Cloudflare 只是粗略地执行这个限制，测试时所有请求都通过了。通过中转获取的地址中转（你自己的 Worker）也能看到。

### 页面和代码访问拒绝浏览器的网站

构建中有中转服务器时（见上文），沙箱中的页面、node 的 fetch 或 curl 对 https 地址发出的 GET（Python 无法等待获取页面，不包括在内） 若被网站拒绝（CORS），只要沙箱的网络（设置 → 运行代码）能到达该网站，就会经由获取页面重新获取。获取页面会先询问（可对某个网站或所有网站选择“不再询问”，与读取网页、导入文件分开记住），获取到的内容原样返回给页面或代码。其他请求（非 GET、非 https、网络无法到达的网站）照常失败。页面或代码放进地址的内容会发送给该网站和中转服务器。

### 面向开发者：页面使用其文件和模型

设置 → 运行代码 →“允许页面使用其文件和模型”（默认关闭）。开启期间，在“文件”标签页中显示的、位于文件夹内的 HTML 页面（模型试用的页面除外）可以使用：

- `nbl.files.list()`、`nbl.files.read(path)`、`nbl.files.write(path, text)`：该页面所在站点的文件（路径从站点顶层算起；写入仅限文本）。
- `nbl.models()`：正在使用的服务商的模型，形如 `{ id, name, context_length?, pricing? }`，其中 `id` 为 `<服务商>/<模型>`。
- `nbl.chat.completions.create(params, { signal })`：OpenAI 的 Chat Completions，为 `openai` 包编写的代码只需把 `client` 换成 `nbl` 即可运行（无需密钥）。`model` 为 `nbl.models()` 中的 id，省略时使用新对话所用的模型。支持文本消息、工具（由页面运行并把结果发回）、`tool_choice`、`response_format`（JSON；服务商有结构化输出时使用它）、`temperature`、`max_tokens` 和 `stream`；其他内容（包括图像）会被拒绝，并抛出写明其名称的 TypeError。每分钟最多 20 次；费用照常记录。

开启期间，内置技能 `page-api` 会告诉模型如何编写这样的页面。这样的页面可以修改其站点的文件，调用模型会产生费用：只为自己编写或信任的页面开启。

### 你自己设备上的服务器

添加 **本地** 并设置其地址（初始为 `http://localhost:11434/v1`；只能是 `localhost` 或 `127.0.0.1`，端口不限）。**查找服务器** 会在不带密钥的情况下，向 Ollama、LM Studio、llama.cpp 和 vLLM 的默认端口请求模型列表。服务器必须允许来自你站点的 CORS：Ollama 需要带上 `OLLAMA_ORIGINS=https://<你的站点>` 启动；LM Studio 需在服务器设置中打开 Enable CORS；vLLM 需带上 `--allowed-origins '["https://<你的站点>"]'` 启动。Safari 不允许 https 页面连接你设备上的服务器，请使用会询问权限的 Chrome、Edge 或 Firefox。密钥可选；保管库只会把它发送到此设备上该地址的聊天和模型列表路径。Ollama（`/api/tags`、`/api/ps`）、LM Studio（`/api/v1/models`，0.4 之前为 `/api/v0/models`）和 llama.cpp 的服务器（`/props`）通过自己的 API 提供的模型信息（是否用于聊天、能否使用工具、图像或思考、大小、加载时的上下文长度）在不带密钥的情况下读取；读取不到时，应用使用 OpenAI 兼容的列表，并向所有模型提供工具。上下文不足 8,000 个 token 时，或服务器拒绝过工具后，工具默认关闭（可在对话的“工具与输出”中打开）；回复建议也默认关闭（可在该连接的设置中打开）。

### 在构建时添加提供商

`VITE_CUSTOM_PROVIDERS` 接收一个 OpenAI 兼容端点的 JSON 数组。它们会自动加入提供商列表、保管库的允许主机以及 CSP。

```bash
VITE_CUSTOM_PROVIDERS='[{"id":"ollama","label":"Ollama","baseUrl":"http://localhost:11434/v1","keyOptional":true}]' npm run build
```

| 字段 | 含义 |
|---|---|
| `id` | 小写字母、数字、连字符 |
| `label` | 显示名称（省略时为 `id`） |
| `baseUrl` | https（http 仅限本机） |
| `keyOptional` | 无需密钥即可使用 |
| `publicModels` | 无需密钥即可获取模型列表 |

配置无效时构建会失败。端点必须允许来自你站点的 CORS；Ollama 需要带上 `OLLAMA_ORIGINS=https://<你的站点>` 启动。由于密钥的发送目标在构建时固定，无法在界面中运行时添加其他提供商。

## API 密钥安全建议

请始终使用**设有用量上限的密钥**：提供商可以设置用量上限时，请设置（见下文）。万一泄露，损失也止于上限。

只保存**日常使用的密钥**，不要保存管理、密钥管理或预配用的密钥（如 OpenRouter 的 provisioning 密钥、OpenAI 的 admin 密钥）。保管库只会把密钥附加到该提供商的 API 上，但万一有脚本在应用中运行，它仍能使用该密钥在那里被允许的一切操作。

- **Venice**: 创建 **INFERENCE** 类型的密钥，设置每日用量上限和有效期。设置 `modelPrivacy: PRIVATE_ONLY` 可以禁止使用被转发给第三方的模型。
- **OpenRouter**: 为密钥设置额度上限。
- **Anthropic**: 在 Console 中设置工作区的支出上限。
- **Gemini**: 免费层级下，Google 可能会用你发送的内容改进其服务（付费层级不会）。
- **DeepSeek**: 预付费，充值金额即为上限。数据由一家中国公司的服务器处理。
- **Groq**: 免费层级有次数和 token 数限制；升级为付费时请设置支出上限。
- **NanoGPT**: 请为密钥设置每日、每周或每月的用量上限。
- **DeepInfra**: 请为密钥设置每月用量上限。
- **Cerebras**: 预付费额度，余额即为上限。
- **Novita**: 请为密钥设置预算（用量上限）。
- **Chutes**: 尚未确认是否可以按密钥设置用量上限，请小额充值使用。
- **Together**: 预付费，没有按密钥的上限，请小额充值使用。
- **Tavily**（工具方式的网页搜索）: 设置用量上限。

## 隐私

应用没有自己的服务器：浏览器把你的请求直接发给提供商。各方能看到的内容：

- **你打开应用的站点及其主机**（按上面的方式部署时为 Cloudflare）：与任何静态站点相同。其请求日志可能记录你的 IP 地址、浏览器的 User-Agent，以及请求了应用的哪些文件（页面、脚本，以及启动时和之后每小时一次的更新检查）。你发给提供商的内容不经过它。对话的地址在 `#` 之后，浏览器不会发送这一部分。
- **中转服务器及其主机**（站点设有用于读取网页、导入文件的中转服务器时）：经由它获取的地址。
- **提供商**、Tavily、Jina Reader 以及模型读取的网站：发给它们的内容、你的 IP 地址和站点的地址（`Origin` 请求头）。它们保存什么、如何使用，取决于各自的政策（见"API 密钥安全建议"）。
- **models.dev**（模型价格的公开列表）：已连接 Anthropic、OpenAI、Gemini、DeepSeek 或 Groq（它们的模型列表不含价格），并在模型选择界面按下“刷新列表”时读取。它能看到你的 IP 地址、浏览器的 User-Agent 和站点的地址。每个人的请求都相同，不含你的任何信息。
- **沙箱中的页面和代码连接的网站**（默认为库的 CDN 和你允许的网站；设置 → 运行代码）：页面或代码发送的内容和你的 IP 地址，不经询问。
- **收到你下载的图像的人**：在应用中生成的图像下载时，会把提示词（含质量标签）、负面提示词、步数和 CFG（改动了模型默认值时）、种子、尺寸、模型和服务商写入文件，格式与 AUTOMATIC1111 web UI 相同（PNG 为文本块，JPEG 和 WebP 为 EXIF），拿到文件的人都能读取。可在"设置 → 图像"中关闭；应用中保存的图像保持不变。
- **没有统计分析，也没有 Cookie。** 应用没有统计分析或跟踪，不加载第三方脚本或字体，不设置 Cookie，发送请求时也不带 Cookie。CSP 只允许应用连接站点本身、提供商和 models.dev；其他网站由获取页面在询问你之后访问，或由沙箱中的页面和代码在“设置 → 运行代码”允许的范围内访问。"设置 → 关于"中的诊断信息只会被复制，由你决定粘贴到哪里。

详见 [docs/security.md](docs/security.md)（英文）§3.1、§3.5 和 §4。

## 报告安全漏洞

请通过 GitHub 的私密漏洞报告（Private vulnerability reporting）报告，不要提交公开的 issue。方法和需要写明的内容见 [SECURITY.md](SECURITY.md)（英文）。

## 免责声明

本软件依据 MIT 许可证（[LICENSE](LICENSE)）"按原样"提供，不附带任何形式的担保。你的 API 密钥、请求产生的费用以及发给提供商的内容，由你自己负责。本项目与它所支持的任何提供商或服务均无关联，也未获得其认可。

## 许可证

MIT（[LICENSE](LICENSE)）。构建时会把所打包的软件包（CodeMirror、Dexie、pdf.js、DOMPurify、highlight.js、marked、Preact 等）的许可证写入 `licenses.md`，并与应用一同提供。字体（Inter，SIL OFL）的许可证以 `licenses-fonts.txt` 提供，Pyodide 的许可证（MPL-2.0；其中的 Python 标准库为 PSF 许可证）以 `licenses-pyodide.txt` 提供，为 `python3` 提供的 Python 软件包的许可证（MIT、BSD、PSF）以 `licenses-python-packages.txt` 提供。这些软件包是 PyPI 的 wheel，构建时只获取一次（保存在 `tmp/python-packages/`，因此首次构建需要网络），并按 `src/lib/sandbox/python-packages.ts` 中固定的版本和 sha256 校验。Danbooru 标签列表由 DraconicDragon/dbr-e621-lists-archive（Unlicense）生成。
