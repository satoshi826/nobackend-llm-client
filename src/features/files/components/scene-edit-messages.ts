// UI text of the 3D editor in the pane (SceneEdit.on-use.tsx), apart from the files' so it loads with the editor
// (Japanese is the reference; see docs/writing.md)
import { defineMessages } from '../../../lib/i18n';

export const t = defineMessages(
  {
    'model.editDone': '編集を終える',
    'model.editLabel': '3D シーンエディタ',
    'model.editFailed': 'このモデルは編集できません: {reason}'
  },
  {
    en: {
      'model.editDone': 'Done editing',
      'model.editLabel': '3D scene editor',
      'model.editFailed': "This model can't be edited: {reason}"
    },
    zh: {
      'model.editDone': '结束编辑',
      'model.editLabel': '3D 场景编辑器',
      'model.editFailed': '无法编辑此模型：{reason}'
    }
  }
);
