// UI text of the pane beside the chat (Pane.tsx), apart from the preview's so it loads with the pane (Japanese is the
// reference; see docs/writing.md)
import { defineMessages } from '../../lib/i18n';

export const t = defineMessages(
  {
    'pane.label': 'ファイル',
    'pane.resize': 'ファイルの幅を変える',
    'pane.full': '全画面にする',
    'pane.half': '半分に戻す',
    'pane.fold': 'たたむ',
    'pane.unfold': '広げる',
    'pane.close': '閉じる'
  },
  {
    en: {
      'pane.label': 'File',
      'pane.resize': 'Resize the file',
      'pane.full': 'Full screen',
      'pane.half': 'Back to half',
      'pane.fold': 'Fold',
      'pane.unfold': 'Unfold',
      'pane.close': 'Close'
    },
    zh: {
      'pane.label': '文件',
      'pane.resize': '调整文件宽度',
      'pane.full': '全屏',
      'pane.half': '恢复一半',
      'pane.fold': '收起',
      'pane.unfold': '展开',
      'pane.close': '关闭'
    }
  }
);
