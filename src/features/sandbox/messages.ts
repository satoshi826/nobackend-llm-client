// Texts of the sandbox feature (the run_javascript tool)
import { defineMessages } from '../../lib/i18n';

export const t = defineMessages(
  {
    'tool.label': 'JavaScript の実行',
    'tool.noCode': '実行するコード（code）が空です。コードを指定してください。',
    'tool.skillFile': '「{path}」はスキルのファイルなので、JavaScript の実行では読めません。read_file で読んだ中身をコードに入れるか、move_file に copy: true を付けて作業フォルダに複製し、そのパスを指定してください。',
    'tool.codeField': 'コード',
    'tool.approvalNote': '隔離された環境で実行します。ネットへの接続や、このアプリ・ファイルへのアクセスはできません。',
    'tool.failed': 'エラー',
    'tool.output': '出力',
    'tabLabel': 'コードの実行',
    'settings.desc': 'HTML の表示と JavaScript の実行は、隔離された環境で行います。ネットへの接続や、このアプリのデータ・ファイルへのアクセスはできません。',
    'settings.tool': 'モデルによる JavaScript の実行',
    'settings.skillScript': 'モデルによるスキルのスクリプトの実行',
    'settings.skillScriptDesc': 'スクリプトが書き出したファイルを保存するかは、この設定に関係なく毎回確認します。',
    'settings.runButtons': 'コードブロックに「実行」ボタンを表示する',
    'settings.runButtonsDesc': '会話や Markdown ファイルの html・svg・js のコードを、その場で表示・実行します。',
    'settings.htmlPreview': 'HTML・SVG ファイルをプレビューで開く',
    'settings.htmlPreviewDesc': 'オフにするとコードで開き、ページは「プレビュー」を押したときだけ動きます。'
  },
  {
    en: {
      'tool.label': 'Run JavaScript',
      'tool.noCode': 'The code to run (code) is empty. Provide the code.',
      'tool.skillFile': '"{path}" is a file of a skill, which run_javascript does not read. Put its text (from read_file) into the code, or copy it into the working folder with move_file and copy: true and give that path.',
      'tool.codeField': 'Code',
      'tool.approvalNote': 'Runs in an isolated space: no network, and no access to this app or your files.',
      'tool.failed': 'Error',
      'tool.output': 'Output',
      'tabLabel': 'Running code',
      'settings.desc': "HTML is shown and JavaScript runs in an isolated space, with no network and no access to this app's data or your files.",
      'settings.tool': 'Let models run JavaScript',
      'settings.skillScript': "Let models run skills' scripts",
      'settings.skillScriptDesc': 'Whether to save the files a script writes is asked every time, whatever this is set to.',
      'settings.runButtons': 'Show "Run" on code blocks',
      'settings.runButtonsDesc': 'Show or run html, svg and js code in conversations and Markdown files right where it is.',
      'settings.htmlPreview': 'Open HTML and SVG files as a preview',
      'settings.htmlPreviewDesc': 'When off they open as code, and the page runs only when you press Preview.'
    },
    zh: {
      'tool.label': '运行 JavaScript',
      'tool.noCode': '要运行的代码（code）为空。请提供代码。',
      'tool.skillFile': '“{path}”是技能的文件，run_javascript 无法读取。请把用 read_file 读到的内容放进代码，或用 move_file 并加上 copy: true 复制到工作文件夹，再指定该路径。',
      'tool.codeField': '代码',
      'tool.approvalNote': '在隔离的环境中运行：无法连接网络，也无法访问本应用或你的文件。',
      'tool.failed': '错误',
      'tool.output': '输出',
      'tabLabel': '运行代码',
      'settings.desc': 'HTML 的显示和 JavaScript 的运行都在隔离的环境中进行，无法连接网络，也无法访问本应用的数据或你的文件。',
      'settings.tool': '允许模型运行 JavaScript',
      'settings.skillScript': '允许模型运行技能的脚本',
      'settings.skillScriptDesc': '无论此处如何设置，是否保存脚本写出的文件每次都会由你确认。',
      'settings.runButtons': '在代码块上显示“运行”按钮',
      'settings.runButtonsDesc': '可以直接显示或运行对话和 Markdown 文件中的 html、svg 和 js 代码。',
      'settings.htmlPreview': '以预览方式打开 HTML 和 SVG 文件',
      'settings.htmlPreviewDesc': '关闭后将以代码方式打开，只有点击“预览”时页面才会运行。'
    }
  }
);
