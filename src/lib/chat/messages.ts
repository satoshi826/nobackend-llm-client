// Texts of lib/chat the user sees (errors). Prompts are in English where they are built
import { defineMessages } from '../i18n';

export const t = defineMessages(
  {
    'events.parseError': '引数を解析できませんでした: {error}',
    'run.stopped': '停止しました。',
    'run.toolStopped': '停止しました。',
    'run.background': 'アプリがバックグラウンドで止められたため、この呼び出しは実行されませんでした。',
    'run.unknownTool': 'ツール「{name}」は使えません。',
    'run.repeated': '同じ呼び出しが繰り返されたため中止しました。',
    'run.forbidden': '設定でこのツールは禁止されています。',
    'run.noApprovalUi': '承認できる画面がありません。',
    'title.new': '新しいチャット',
    'summary.empty': '要約が空でした。別のモデルで試してください。',
    'side.cut': 'モデルの答えが長さの上限で途中で切れました。もう一度試すか、別のモデルを選んでください。'
  },
  {
    en: {
      'events.parseError': 'Could not parse the arguments: {error}',
      'run.stopped': 'Stopped.',
      'run.toolStopped': 'Stopped by the user.',
      'run.background': 'Not run: the app was paused in the background before this call was complete.',
      'run.unknownTool': 'The tool "{name}" is not available.',
      'run.repeated': 'Stopped because the same call was repeated.',
      'run.forbidden': 'This tool is blocked in settings.',
      'run.noApprovalUi': 'There is no screen to approve this on.',
      'title.new': 'New chat',
      'summary.empty': 'The summary was empty. Try another model.',
      'side.cut': "The model's answer was cut off at its length limit. Try again, or choose another model."
    },
    zh: {
      'events.parseError': '无法解析参数：{error}',
      'run.stopped': '已停止。',
      'run.toolStopped': '已停止。',
      'run.background': '应用在后台被暂停，此调用未执行。',
      'run.unknownTool': '工具“{name}”不可用。',
      'run.repeated': '由于重复了相同的调用，已中止。',
      'run.forbidden': '此工具已在设置中被禁止。',
      'run.noApprovalUi': '没有可以进行批准的界面。',
      'title.new': '新对话',
      'summary.empty': '摘要为空。请换一个模型再试。',
      'side.cut': '模型的回答达到长度上限被截断了。请重试，或换一个模型。'
    }
  }
);
