// UI text of the preview, and of the question asked before changes not saved are lost (Japanese is the reference; see
// docs/writing.md)
import { defineMessages } from '../../lib/i18n';

export const t = defineMessages(
  {
    'preview.label': 'プレビュー',
    'preview.close': '閉じる',
    'preview.prev': '前へ',
    'preview.next': '次へ',
    'preview.at': '{n} / {total}',
    'unsaved.title': '変更を破棄しますか？',
    'unsaved.message': '保存していない変更は失われます。',
    'unsaved.discard': '破棄'
  },
  {
    en: {
      'preview.label': 'Preview',
      'preview.close': 'Close',
      'preview.prev': 'Previous',
      'preview.next': 'Next',
      'preview.at': '{n} / {total}',
      'unsaved.title': 'Discard changes?',
      'unsaved.message': 'Your unsaved changes will be lost.',
      'unsaved.discard': 'Discard'
    },
    zh: {
      'preview.label': '预览',
      'preview.close': '关闭',
      'preview.prev': '上一个',
      'preview.next': '下一个',
      'preview.at': '{n} / {total}',
      'unsaved.title': '放弃更改？',
      'unsaved.message': '未保存的更改将会丢失。',
      'unsaved.discard': '放弃'
    }
  }
);
