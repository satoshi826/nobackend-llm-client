import { defineMessages } from '../src/lib/i18n/index.ts';

export const t = defineMessages(
  {
    usage: `使い方:
  nbl [オプション] [メッセージ]   メッセージを送り、回答を表示します。メッセージを省くと続けて入力できます。
  nbl keys [接続先]         API キーを設定する画面を開きます。
  nbl models                      使えるモデルを一覧表示します。
  nbl allowed                     このフォルダで常に許可したものを一覧表示し、取り消します。

オプション:
  -c, --continue              このフォルダの最後の会話を続けます。
  -m, --model <名前>          モデルを「接続先/モデル」で選びます。
  -h, --help                  この説明を表示します。

モデルは、nbl を実行したフォルダのファイルを読み書きします。パイプで渡した内容は、メッセージの後に加えます。`,
    badOption: '{option} というオプションはありません。nbl --help で使い方を表示します。',
    needsValue: '{option} には値が必要です。',
    notBuilt: '画面のファイルがまだありません。npm run build:cli で作成してください。',
    noBrowser: 'Google Chrome が見つかりません。インストールするか、NBL_CLI_BROWSER にブラウザのパスを指定してください。',
    busy: '別の nbl が実行中です。終了してからもう一度実行してください。',
    folderTooWide: '{folder} では実行できません。作業するフォルダに移動してください。',
    tooManyFiles: 'ファイルが {max} 件を超えるフォルダでは実行できません。作業するフォルダに移動してください。',
    secrets: 'モデルから見えないファイル（パスワードやキーを含む可能性があります）: {files}',
    unfit: 'モデルから見えないファイル（フォルダが深すぎるか、パスが長すぎるか、アプリで使えない名前です）: {files}',
    andMore: '{files} ほか {n} 件',
    noKey: 'API キーが設定されていません。nbl keys で設定してください。',
    noModel: '使えるモデルがありません。',
    unknownModel: '{model} というモデルはありません。nbl models で一覧を表示します。',
    noLast: 'このフォルダに続ける会話がないため、新しい会話を始めます。',
    continuing: '会話を続けます: {title}',
    model: 'モデル: {model}',
    deleted: '削除したファイルは {trash} に移動しました。',
    prompt: 'メッセージ',
    promptHint: 'Ctrl-C で回答を停止、Ctrl-D で終了',
    stopped: '停止しました。',
    waitingInput: '標準入力の終わりを待っています。使わないときは、コマンドの後に < /dev/null を付けて実行してください。',
    waitingTasks: 'タスクが終わるまで待っています。',
    asksToRun: '{tool} の実行を確認してください',
    runsCode: '実行するコード:',
    imports: 'コードが読み込むファイル:',
    changed: '確認で見せた内容と違うため、実行しませんでした: {paths}',
    importsMore: '実行するまで分からないファイルも読み込むことがあります。',
    installsPython: '先に Python（{size}）をインストールします。',
    unseen: 'ファイルへの変更は、実行してはじめて分かります。',
    command: 'コマンド:',
    deletes: '削除（{size}）: {path}',
    moves: '移動: {from} → {to}',
    copies: 'コピー: {from} → {to}',
    sameLines: '… 変更のない {n} 行',
    yes: '実行',
    always: 'このフォルダでは常に許可: {what}',
    deletingFiles: 'ファイルの削除',
    runningCode: 'コードの実行（確認なしでファイルを変更できます）',
    reaching: 'コードから {host} への接続',
    allowed: 'このフォルダで常に許可しているもの（番号で取り消し）',
    allowedNone: 'このフォルダで常に許可しているものはありません。',
    keepAllowed: '終了',
    no: '拒否',
    reason: '拒否する理由をモデルに伝える',
    noTerminal: 'ターミナルがないため確認できず、実行しませんでした。',
    sites: '実行したコードが、許可していないサイトに接続しようとしました: {hosts}',
    sitesOnce: '次の実行に限り許可',
    sitesAlways: 'このフォルダでは常に許可',
    sitesNo: '拒否',
    own: '自分の言葉で答える',
    denied: '拒否しました。',
    failed: 'エラー: {message}',
    limit: 'ツールを続けて使える回数の上限に達したため、回答を止めました。続けるには「続けて」などと送ってください。',
    made: '作成したファイル: {path}',
    keysTitle: 'API キー',
    keysProvider: '接続先',
    keysOpen: 'API キーを設定する画面を開きました。設定が終わったら画面を閉じてください。',
    keysSet: 'API キーを設定済み: {names}',
    keysNone: 'API キーは設定されていません。',
    unknownProvider: '{provider} という接続先はありません。次から選んでください: {all}'
  },
  {
    en: {
      usage: `Usage:
  nbl [options] [message]   Send a message and show the answer. Leave the message out to keep typing them.
  nbl keys [provider]       Open a window to set API keys.
  nbl models                List the models you can use.
  nbl allowed               List what is always allowed in this folder, and take it back.

Options:
  -c, --continue            Continue this folder's last conversation.
  -m, --model <name>        Choose a model as provider/model.
  -h, --help                Show this help.

Models read and write the files in the folder you run nbl in. Piped input is added after the message.`,
      badOption: 'There is no option {option}. Run nbl --help to see how to use nbl.',
      needsValue: '{option} needs a value.',
      notBuilt: "The page's files aren't built yet. Run npm run build:cli.",
      noBrowser: 'Google Chrome was not found. Install it, or set NBL_CLI_BROWSER to the path of a browser.',
      busy: 'Another nbl is running. Try again once it has ended.',
      folderTooWide: "nbl can't run in {folder}. Go to the folder you want to work in.",
      tooManyFiles: "nbl can't run in a folder with more than {max} files. Go to the folder you want to work in.",
      secrets: 'Files hidden from the model because they may hold passwords or keys: {files}',
      unfit: 'Files hidden from the model because their path is too deep or too long, or the app cannot take their name: {files}',
      andMore: '{files} and {n} more',
      noKey: 'No API key is set. Run nbl keys to set one.',
      noModel: 'There is no model you can use.',
      unknownModel: 'There is no model {model}. Run nbl models to list them.',
      noLast: 'This folder has no conversation to continue, so a new one starts.',
      continuing: 'Continuing: {title}',
      model: 'Model: {model}',
      deleted: 'Deleted files were moved to {trash}',
      prompt: 'Message',
      promptHint: 'Ctrl-C stops the answer, Ctrl-D quits',
      stopped: 'Stopped.',
      waitingInput: 'Waiting for the end of standard input. To run without it, add < /dev/null to the command.',
      waitingTasks: 'Waiting for a task to end.',
      asksToRun: 'Allow {tool} to run?',
      runsCode: 'Code it runs:',
      imports: 'File the code loads:',
      changed: 'Not run, as these files are not what you were shown: {paths}',
      importsMore: 'It may load other files, known only once it runs.',
      installsPython: 'Installs Python first ({size}).',
      unseen: 'What it changes is known only once it runs.',
      command: 'Command:',
      deletes: 'Delete ({size}): {path}',
      moves: 'Move: {from} → {to}',
      copies: 'Copy: {from} → {to}',
      sameLines: '… {n} unchanged lines',
      yes: 'Run',
      always: 'Always allow in this folder: {what}',
      deletingFiles: 'deleting files',
      runningCode: 'running code, which can change files without asking',
      reaching: 'code reaching {host}',
      allowed: 'Always allowed in this folder (a number takes it back)',
      allowedNone: 'Nothing is always allowed in this folder.',
      keepAllowed: 'Done',
      no: 'Deny',
      reason: 'Tell the model why you deny it',
      noTerminal: 'Not run: there is no terminal to ask in.',
      sites: 'The code that ran tried to reach sites you have not allowed: {hosts}',
      sitesOnce: 'Allow for the next run',
      sitesAlways: 'Always allow in this folder',
      sitesNo: 'Deny',
      own: 'Answer in your own words',
      denied: 'Denied.',
      failed: 'Error: {message}',
      limit: 'The answer stopped at the limit of tool calls in a row. Send a message such as "go on" to continue.',
      made: 'Made {path}',
      keysTitle: 'API keys',
      keysProvider: 'Provider',
      keysOpen: 'A window to set API keys is open. Close it when you are done.',
      keysSet: 'API keys set: {names}',
      keysNone: 'No API key is set.',
      unknownProvider: 'There is no provider {provider}. Choose one of: {all}'
    },
    zh: {
      usage: `用法:
  nbl [选项] [消息]       发送消息并显示回答。省略消息时可连续输入。
  nbl keys [服务商]       打开设置 API 密钥的窗口。
  nbl models              列出可用的模型。
  nbl allowed             列出在此文件夹中始终允许的内容，并可撤销。

选项:
  -c, --continue          继续此文件夹中的上一个对话。
  -m, --model <名称>      以“服务商/模型”选择模型。
  -h, --help              显示此说明。

模型会读写运行 nbl 的文件夹中的文件。通过管道传入的内容会加在消息之后。`,
      badOption: '没有选项 {option}。运行 nbl --help 查看用法。',
      needsValue: '{option} 需要一个值。',
      notBuilt: '页面文件尚未生成。请运行 npm run build:cli。',
      noBrowser: '未找到 Google Chrome。请安装，或在 NBL_CLI_BROWSER 中指定浏览器的路径。',
      busy: '另一个 nbl 正在运行。请在其结束后重试。',
      folderTooWide: '无法在 {folder} 中运行。请转到要工作的文件夹。',
      tooManyFiles: '无法在超过 {max} 个文件的文件夹中运行。请转到要工作的文件夹。',
      secrets: '对模型隐藏的文件（可能包含密码或密钥）：{files}',
      unfit: '对模型隐藏的文件（文件夹过深、路径过长，或名称无法在应用中使用）：{files}',
      andMore: '{files} 等另外 {n} 个',
      noKey: '未设置 API 密钥。请运行 nbl keys 进行设置。',
      noModel: '没有可用的模型。',
      unknownModel: '没有模型 {model}。运行 nbl models 查看列表。',
      noLast: '此文件夹没有可继续的对话，将开始新对话。',
      continuing: '继续对话：{title}',
      model: '模型：{model}',
      deleted: '已删除的文件移动到了 {trash}',
      prompt: '消息',
      promptHint: 'Ctrl-C 停止回答，Ctrl-D 退出',
      stopped: '已停止。',
      waitingInput: '正在等待标准输入结束。如不使用标准输入，请在命令后加上 < /dev/null。',
      waitingTasks: '正在等待任务结束。',
      asksToRun: '允许运行 {tool} 吗？',
      runsCode: '将运行的代码：',
      imports: '代码加载的文件：',
      changed: '与确认时显示的内容不同，因此未运行：{paths}',
      importsMore: '还可能加载其他文件，运行后才能知道。',
      installsPython: '首先安装 Python（{size}）。',
      unseen: '只有运行后才能知道它更改了什么。',
      command: '命令：',
      deletes: '删除（{size}）：{path}',
      moves: '移动：{from} → {to}',
      copies: '复制：{from} → {to}',
      sameLines: '… {n} 行未更改',
      yes: '运行',
      always: '在此文件夹中始终允许：{what}',
      deletingFiles: '删除文件',
      runningCode: '运行代码（可以不经询问更改文件）',
      reaching: '代码连接 {host}',
      allowed: '在此文件夹中始终允许的内容（输入编号即可撤销）',
      allowedNone: '此文件夹中没有始终允许的内容。',
      keepAllowed: '结束',
      no: '拒绝',
      reason: '告诉模型拒绝的原因',
      noTerminal: '未运行：没有可用于询问的终端。',
      sites: '运行的代码尝试连接未允许的网站：{hosts}',
      sitesOnce: '仅允许下一次运行',
      sitesAlways: '在此文件夹中始终允许',
      sitesNo: '拒绝',
      own: '用自己的话回答',
      denied: '已拒绝。',
      failed: '错误：{message}',
      limit: '已达到连续调用工具的上限，回答已停止。发送“继续”等消息即可继续。',
      made: '已创建 {path}',
      keysTitle: 'API 密钥',
      keysProvider: '服务商',
      keysOpen: '已打开设置 API 密钥的窗口。完成后请关闭窗口。',
      keysSet: '已设置 API 密钥：{names}',
      keysNone: '未设置 API 密钥。',
      unknownProvider: '没有服务商 {provider}。请从以下选择：{all}'
    }
  }
);
