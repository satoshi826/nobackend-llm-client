// UI text of the 3D editor in the pane (SceneEdit.on-use.tsx), apart from the files' so it loads with the editor
// (Japanese is the reference; see docs/writing.md)
import { defineMessages } from '../../../lib/i18n';

export const t = defineMessages(
  {
    'model.editDone': '編集を終える',
    'model.editLabel': '3D シーンエディタ',
    'model.editFailed': 'このモデルは編集できません: {reason}',
    'model.declinedOne': 'あなたの変更と重なる、モデルの変更 {n} 件を反映していません',
    'model.declinedMany': 'あなたの変更と重なる、モデルの変更 {n} 件を反映していません',
    'model.declinedRow': '{what}: あなた {mine} / モデル {theirs}',
    'model.takeDeclined': 'モデルの値にする',
    'model.declinedRemoved': '{what}: あなたが削除 / モデルが変更',
    'model.declinedKept': '{what}: あなたが変更 / モデルが削除',
    'model.dismissDeclined': '閉じる'
  },
  {
    en: {
      'model.editDone': 'Done editing',
      'model.editLabel': '3D scene editor',
      'model.editFailed': "This model can't be edited: {reason}",
      'model.declinedOne': "{n} of the model's changes overlaps yours and wasn't made",
      'model.declinedMany': "{n} of the model's changes overlap yours and weren't made",
      'model.declinedRow': '{what}: yours {mine} / model {theirs}',
      'model.takeDeclined': "Use the model's values",
      'model.declinedRemoved': '{what}: you deleted it / the model changed it',
      'model.declinedKept': '{what}: you changed it / the model deleted it',
      'model.dismissDeclined': 'Dismiss'
    },
    zh: {
      'model.editDone': '结束编辑',
      'model.editLabel': '3D 场景编辑器',
      'model.editFailed': '无法编辑此模型：{reason}',
      'model.declinedOne': '模型有 {n} 处更改与你的更改重叠，未应用',
      'model.declinedMany': '模型有 {n} 处更改与你的更改重叠，未应用',
      'model.declinedRow': '{what}：你 {mine} / 模型 {theirs}',
      'model.takeDeclined': '使用模型的值',
      'model.declinedRemoved': '{what}：你已删除 / 模型做了更改',
      'model.declinedKept': '{what}：你做了更改 / 模型已删除',
      'model.dismissDeclined': '关闭'
    }
  }
);
