// UI text of the 3D editor in the pane (SceneEdit.on-use.tsx), apart from the files' so it loads with the editor
// (Japanese is the reference; see docs/writing.md)
import { defineMessages } from '../../../lib/i18n';

export const t = defineMessages(
  {
    'model.editDone': '編集を終える',
    'model.saved': '保存しました',
    'model.editLabel': '3D シーンエディタ',
    'model.editFailed': 'このモデルは編集できません: {reason}',
    'model.viewedLight': 'ビューアで選んだ光は、シーンにはまだ設定されていません。',
    'model.useViewedLight': 'この光を設定',
    'model.leaveViewedLight': '設定せずに閉じる'
  },
  {
    en: {
      'model.editDone': 'Done editing',
      'model.saved': 'Saved',
      'model.editLabel': '3D scene editor',
      'model.editFailed': "This model can't be edited: {reason}",
      'model.viewedLight': 'The light you chose in the viewer is not set in the scene.',
      'model.useViewedLight': 'Use this light',
      'model.leaveViewedLight': 'Close without setting it'
    },
    zh: {
      'model.editDone': '结束编辑',
      'model.saved': '已保存',
      'model.editLabel': '3D 场景编辑器',
      'model.editFailed': '无法编辑此模型：{reason}',
      'model.viewedLight': '在查看器中选择的灯光尚未设置到场景中。',
      'model.useViewedLight': '使用此灯光',
      'model.leaveViewedLight': '不设置并关闭'
    }
  }
);
