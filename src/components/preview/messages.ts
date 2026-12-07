// UI text of the preview (Japanese is the reference; see docs/writing.md)
import { defineMessages } from '../../lib/i18n';

export const t = defineMessages(
  {
    'preview.label': 'プレビュー',
    'preview.close': '閉じる',
    'preview.prev': '前へ',
    'preview.next': '次へ',
    'preview.at': '{n} / {total}'
  },
  {
    en: {
      'preview.label': 'Preview',
      'preview.close': 'Close',
      'preview.prev': 'Previous',
      'preview.next': 'Next',
      'preview.at': '{n} / {total}'
    },
    zh: {
      'preview.label': '预览',
      'preview.close': '关闭',
      'preview.prev': '上一个',
      'preview.next': '下一个',
      'preview.at': '{n} / {total}'
    }
  }
);
