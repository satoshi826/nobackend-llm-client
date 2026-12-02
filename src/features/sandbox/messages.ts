// Texts of the sandbox feature (its settings, and its group in a chat's tools)
import { defineMessages } from '../../lib/i18n';

export const t = defineMessages(
  {
    'tabLabel': 'コードの実行',
    'settings.desc': 'HTML の表示と JavaScript の実行は、隔離された環境で行います。このアプリのデータにはアクセスできず、ネットへの接続も下の開発者向けの設定を除いてできません。モデルが実行する JavaScript には、その会話のファイルとスキルを渡します。',
    'settings.tool': 'モデルによる JavaScript の実行',
    'settings.toolDesc': 'コードやスクリプトが書き出したファイルを保存するかは、この設定に関係なく毎回確認します。',
    'settings.runButtons': 'コードブロックに「実行」ボタンを表示する',
    'settings.runButtonsDesc': '会話や Markdown ファイルの html・svg・js のコードを、その場で表示・実行します。',
    'settings.htmlPreview': 'HTML・SVG ファイルをプレビューで開く',
    'settings.htmlPreviewDesc': 'オフにするとコードで開き、ページは「プレビュー」を押したときだけ動きます。',
    'settings.developer': '開発者向け',
    'settings.codeNetwork': 'コードからの Web 取得',
    'settings.codeNetworkDesc': 'モデルが実行する JavaScript から、fetch で Web のデータを取れるようになります。',
    'settings.codeNetworkNote': '取得は取得用ページを通して GET だけで行い、新しいサイトや、モデルが組み立てたアドレスはそのつど確認します。'
  },
  {
    en: {
      'tabLabel': 'Running code',
      'settings.desc': "HTML is shown and JavaScript runs in an isolated space, with no access to this app's data and no network but what the developer setting below allows. JavaScript a model runs gets the conversation's files and the skills.",
      'settings.tool': 'Let models run JavaScript',
      'settings.toolDesc': 'Whether to save the files the code or a script writes is asked every time, whatever this is set to.',
      'settings.runButtons': 'Show "Run" on code blocks',
      'settings.runButtonsDesc': 'Show or run html, svg and js code in conversations and Markdown files right where it is.',
      'settings.htmlPreview': 'Open HTML and SVG files as a preview',
      'settings.htmlPreviewDesc': 'When off they open as code, and the page runs only when you press Preview.',
      'settings.developer': 'For developers',
      'settings.codeNetwork': 'Web access from code',
      'settings.codeNetworkDesc': 'Lets JavaScript a model runs get data from the web with fetch.',
      'settings.codeNetworkNote': "Requests go through the fetch page, GET only, and you're asked before each new site and each address the model put together."
    },
    zh: {
      'tabLabel': '运行代码',
      'settings.desc': 'HTML 的显示和 JavaScript 的运行都在隔离的环境中进行，无法访问本应用的数据，除下方面向开发者的设置外也无法连接网络。模型运行的 JavaScript 会获得该对话的文件和技能。',
      'settings.tool': '允许模型运行 JavaScript',
      'settings.toolDesc': '无论此处如何设置，是否保存代码或脚本写出的文件每次都会由你确认。',
      'settings.runButtons': '在代码块上显示“运行”按钮',
      'settings.runButtonsDesc': '可以直接显示或运行对话和 Markdown 文件中的 html、svg 和 js 代码。',
      'settings.htmlPreview': '以预览方式打开 HTML 和 SVG 文件',
      'settings.htmlPreviewDesc': '关闭后将以代码方式打开，只有点击“预览”时页面才会运行。',
      'settings.developer': '面向开发者',
      'settings.codeNetwork': '代码从网络获取',
      'settings.codeNetworkDesc': '让模型运行的 JavaScript 可以用 fetch 从网络获取数据。',
      'settings.codeNetworkNote': '请求通过获取页面进行，仅限 GET；每个新网站和模型拼出的地址都会先询问你。'
    }
  }
);
