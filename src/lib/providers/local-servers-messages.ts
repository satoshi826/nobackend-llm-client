// Texts of local-servers.on-use.ts, loaded with it
import { defineMessages } from '../i18n/index';

export const t = defineMessages(
  {
    webkit: 'Safari からは、このデバイスのサーバーに接続できません。',
    'webkit.hint': 'Safari は、https のページから http://localhost への接続を止めます。iPhone と iPad ではどのブラウザも同じです。Mac、Windows、Linux などの Chrome、Edge、Firefox で開いてください。',
    denied: 'このデバイスのサーバーへの接続が、ブラウザで許可されていません。',
    'denied.hint': 'アドレスバーの左のボタンからこのサイトの権限を開き、ローカルネットワークまたはこのデバイスへのアクセスを許可してから、もう一度試してください。',
    unanswered: 'このデバイスのサーバーへの接続が、ブラウザでまだ許可されていません。',
    'unanswered.hint': 'もう一度試し、ブラウザの確認で「許可」を選んでください。',
    stopped: 'サーバーに接続できませんでした。起動していないか、このサイトからの接続（CORS）を許可していません。どちらなのかは、ブラウザからは分かりません。',
    noneFound: '既定のポートにサーバーは見つかりませんでした。起動していないか、このサイトからの接続（CORS）を許可していません。',
    'steps.ollama': 'Ollama: 起動しているか確認し、環境変数 OLLAMA_ORIGINS に {origin} を入れて起動し直してください。',
    'steps.lmstudio': 'LM Studio: 「Developer」でサーバーを起動し、サーバー設定の Enable CORS をオンにしてください。',
    'steps.llamacpp': 'llama.cpp: llama-server が起動しているか確認してください。このサイトからの接続は、起動時に制限していなければ許可されています。',
    'steps.vllm': "vLLM: --allowed-origins '[\"{origin}\"]' を付けて起動してください。"
  },
  {
    en: {
      webkit: "Safari can't connect to a server on this device.",
      'webkit.hint': 'Safari blocks connections from an https page to http://localhost. So does every browser on an iPhone or iPad. Open this site in Chrome, Edge or Firefox on Mac, Windows or Linux.',
      denied: "The browser doesn't allow this site to connect to a server on this device.",
      'denied.hint': "Open this site's permissions from the button at the left of the address bar, allow access to the local network or to this device, then try again.",
      unanswered: "The browser hasn't been told yet that this site may connect to a server on this device.",
      'unanswered.hint': 'Try again, and choose Allow when the browser asks.',
      stopped: "Couldn't connect to the server. It isn't running, or it doesn't allow connections from this site (CORS). The browser doesn't tell which.",
      noneFound: "No server was found at the default ports. None is running, or it doesn't allow connections from this site (CORS).",
      'steps.ollama': 'Ollama: check that it is running, and restart it with {origin} in the OLLAMA_ORIGINS environment variable.',
      'steps.lmstudio': 'LM Studio: start the server under Developer, and turn on Enable CORS in the server settings.',
      'steps.llamacpp': 'llama.cpp: check that llama-server is running. It allows connections from this site unless started with a limit.',
      'steps.vllm': "vLLM: start it with --allowed-origins '[\"{origin}\"]'."
    },
    zh: {
      webkit: '无法从 Safari 连接此设备上的服务器。',
      'webkit.hint': 'Safari 会阻止 https 页面连接 http://localhost。在 iPhone 和 iPad 上，所有浏览器都是如此。请在 Mac、Windows 或 Linux 上用 Chrome、Edge 或 Firefox 打开本站。',
      denied: '浏览器未允许本站连接此设备上的服务器。',
      'denied.hint': '请通过地址栏左侧的按钮打开本站的权限，允许访问本地网络或此设备，然后重试。',
      unanswered: '尚未在浏览器中允许本站连接此设备上的服务器。',
      'unanswered.hint': '请重试，并在浏览器询问时选择“允许”。',
      stopped: '无法连接到服务器。它没有启动，或未允许来自本站的连接（CORS）。浏览器无法区分是哪一种。',
      noneFound: '在默认端口未找到服务器。服务器没有启动，或未允许来自本站的连接（CORS）。',
      'steps.ollama': 'Ollama：请确认它已启动，并在环境变量 OLLAMA_ORIGINS 中加入 {origin} 后重新启动。',
      'steps.lmstudio': 'LM Studio：请在“Developer”中启动服务器，并在服务器设置中打开 Enable CORS。',
      'steps.llamacpp': 'llama.cpp：请确认 llama-server 已启动。除非启动时做了限制，否则它允许来自本站的连接。',
      'steps.vllm': "vLLM：请加上 --allowed-origins '[\"{origin}\"]' 启动。"
    }
  }
);
