# nobackend-llm-client

[English](README.md) | [日本語](README.ja.md) | **简体中文**

> 没有服务器的 LLM 聊天应用。使用你自己的 API 密钥，在浏览器中运行。

如果你想使用审查较少的模型或开放模型，又不想把对话留在 SaaS 产品中，这个应用就是为你准备的。你无需运维服务器，也无需在自己的设备上运行 LLM。

- **没有服务器**：应用只有静态文件。消息从浏览器直接发送给 LLM 服务商（Venice、OpenRouter、Anthropic 等），费用按用量付给服务商。ChatGPT Plus 等包月订阅无法在这里使用。
- **对话留在你手中**：对话、文件、设置和 API 密钥都保存在浏览器中。在 Chrome 和 Edge 中，可以把文件保存在你选择的文件夹中，对话的副本也会放在那里。服务商是否保存你发送的内容，取决于服务商。
- **隔离运行模型的代码**：模型编写的代码和页面在浏览器中的隔离区域（沙箱）里运行，无法读取 API 密钥和对话。

界面支持简体中文、英语和日语。自动测试使用 Chromium（Chrome 和 Edge 的引擎）和 WebKit（Safari 的引擎），不包括 Firefox。

## 开始使用

请准备 [Node.js](https://nodejs.org/) 22 和一个 LLM 服务商的账户。

```bash
git clone https://github.com/satoshi826/nobackend-llm-client
cd nobackend-llm-client
npm install
npm run dev
```

1. 在浏览器中打开 `http://localhost:5173`。
2. 选择服务商。
3. 在服务商的网站上创建 API 密钥，并设置[费用上限](docs/guide.zh-CN.md#各服务商的-api-密钥)。
4. 粘贴并保存密钥。随后会显示聊天界面。

使用应用期间，请让 `npm run dev` 保持运行。

共有 13 家服务商，之后还可以添加其他服务商。

| 目的 | 服务商 |
|---|---|
| 用一个密钥使用多家公司的模型 | OpenRouter、NanoGPT、Venice |
| 使用某一家公司的模型 | Anthropic（Claude）、OpenAI（GPT）、Google Gemini、DeepSeek |
| 使用开放模型 | Groq、Cerebras、DeepInfra、Novita、Chutes、Together |

想在手机上使用时，请[部署到你自己的站点](docs/self-hosting.zh-CN.md)，例如 Cloudflare。你自己设备上运行的 Ollama 和 LM Studio 也[可以作为服务商使用](docs/guide.zh-CN.md#你自己设备上的服务器)。

## 功能

- **对话**：可以重新生成回答、编辑消息，或换一个模型重新生成，之前的回答也会保留。还有不保存在浏览器中的临时对话。
- **比较模型**：并排查看模型，比较价格和上下文长度（一次能处理的文字量）。标有 `private` 的是服务商明确表示不保存提示词（你发送的文字）的模型。
- **文件**：模型可以制作文档、表格和网页，并保存到每个对话的文件夹中。更改后可以恢复到之前的版本。也可以附加图像、PDF、CSV 等文件。
- **运行代码**：模型用 JavaScript 和 Python 计算和处理数据。运行前会显示代码并询问你。首次使用 Python 时，会向浏览器下载约 13 MB。
- **3D**：通过对话制作 3D 模型和场景，在界面中编辑，并导出为图像或视频。图像还可以用路径追踪（计算光的反射和折射）绘制。用于 Blender 的 Python 脚本可以在浏览器中运行，也能读写 `.blend` 文件（Blender 5.0 及更新版本）。
- **生成图像和视频**：可以从文字或图像生成。Venice、OpenRouter 和 Gemini 两者都支持；OpenAI、NanoGPT 和 DeepInfra 仅支持图像。
- **网络**：模型可以搜索、读取网页和保存文件。获取网页前会显示地址并询问你。
- **技能**：添加某项工作的操作说明（`SKILL.md`）后，模型会在需要时读取。
- **任务**：生成视频等耗时较长的工作进行时，可以继续对话。
- **用量**：按模型和对话显示费用和 token 数。
- **安装为应用**：部署到自己站点的应用，打开过一次后，离线时也能启动并阅读对话。
- **终端**：使用 [`nbl` 命令](docs/guide.zh-CN.md#在终端中使用-nbl)，让模型读写文件夹中的文件。支持 macOS 和 Linux。

## 数据保存在哪里

| 数据 | 保存位置 |
|---|---|
| 对话、设置、技能、用量 | 浏览器中 |
| 文件 | 浏览器中。在 Chrome 和 Edge 中可以改为你选择的文件夹，对话、设置、技能和用量的副本也会保存到该文件夹 |
| API 密钥 | 浏览器中与应用本身分开的“密钥保险库”。不包含在文件夹的副本和备份中 |

数据按站点（例如 `localhost:5173` 和你自己的站点）和浏览器分别保存，不会与其他设备同步。

**存储空间不足等情况下，浏览器可能会删除保存的数据。** 在“设置 → 隐私与数据”中，可以降低数据被删除的可能，也可以导出备份。备份不包含 API 密钥、文件的旧版本、最近删除的项目和用量。

iPhone 和 iPad 的 Safari 会删除 7 天未打开的网站的数据。通过共享菜单的“添加到主屏幕”添加应用，并从那里打开，数据就不会被删除。

## 发送给谁，发送什么

- **服务商**：对话内容、附件和 API 密钥。保存多久、如何使用，取决于服务商的政策。使用模型列表中标有“外部中转”的模型时，服务商会把内容中转给其他公司。
- **搜索服务，以及模型所读网页的网站**：搜索词和地址。无法直接获取的网页会通过外部服务 Jina Reader 读取。
- **模型的代码连接的网站**：代码发送的内容。默认情况下，连接库的分发网站以外的网站前会询问你。
- **提供应用的站点**：IP 地址和浏览器类型。不会发送对话内容。

应用没有统计分析，也不使用 Cookie。下载在应用中生成的图像时，提示词会写入文件。可以在“设置 → 图像”中关闭。

能保护什么、不能保护什么，请见 [Security](docs/security.md)（英文）。

## 安全使用 API 密钥

- **请使用设有用量上限的密钥。** 即使密钥泄露，损失也不会超过上限。
- 不要保存用于创建或管理密钥的密钥，例如 OpenRouter 的 provisioning 密钥和 OpenAI 的 admin 密钥。
- 使用 Gemini 的免费额度时，发送的内容可能会被用于改进 Google 的服务。
- 发送给 DeepSeek 的内容在中国公司的服务器上处理。

上限的设置方法请见[各服务商的说明](docs/guide.zh-CN.md#各服务商的-api-密钥)。

## 文档

| 目的 | 文档 |
|---|---|
| 使用终端、本地 LLM、网页获取，或在页面中使用模型 | [使用详解](docs/guide.zh-CN.md) |
| 部署到自己的站点，或用源代码核对站点上的文件 | [自行部署](docs/self-hosting.zh-CN.md) |
| 了解能保护什么、不能保护什么 | [Security](docs/security.md)（英文） |
| 参与开发 | [Development](docs/development.md)、[Principles](docs/principles.md)（英文） |

## 报告安全漏洞

请不要提交公开的 issue，而是使用 GitHub 的私密漏洞报告（Private vulnerability reporting）。步骤见 [SECURITY.md](SECURITY.md)（英文）。

## 许可证与免责声明

采用 [MIT 许可证](LICENSE)。所含软件的许可证在构建时写入 `dist/` 中名称以 `licenses` 开头的文件。

运行 Blender 脚本的 `bpy` 是为本项目编写的，不包含 Blender 以 GPL 发布的源代码。编写时在 Blender 5.3 中运行相同的脚本，并对比结果。不参与编写的子代理将代码与 Blender 的源代码做了比对，确认没有留下并非结果所必需的相似代码。详情见 [How it is made](docs/bpy.md#how-it-is-made)（英文）。本项目与 Blender Foundation 没有合作关系。感谢所有开发 [Blender](https://www.blender.org/) 的人。

本软件按原样提供，不附带任何担保。API 费用和发送给服务商的内容由你自己负责。本项目与所支持的服务商没有合作关系。
