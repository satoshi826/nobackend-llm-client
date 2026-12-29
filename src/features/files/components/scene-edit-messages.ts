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
    'model.leaveViewedLight': '設定せずに閉じる',
    'untaken.list': '保存できなかった変更: {changes}',
    'untaken.mesh': '{name} の形',
    'untaken.added': '追加したものの一部',
    'untaken.copy': '{name} の複製',
    'untaken.place': '{name} の位置',
    'untaken.material': '素材 {name}',
    'untaken.motion': '{name} の動き',
    'untaken.close': '閉じる'
  },
  {
    en: {
      'model.editDone': 'Done editing',
      'model.saved': 'Saved',
      'model.editLabel': '3D scene editor',
      'model.editFailed': "This model can't be edited: {reason}",
      'model.viewedLight': 'The light you chose in the viewer is not set in the scene.',
      'model.useViewedLight': 'Use this light',
      'model.leaveViewedLight': 'Close without setting it',
      'untaken.list': 'Not saved: {changes}',
      'untaken.mesh': 'shape of {name}',
      'untaken.added': 'part of what you added',
      'untaken.copy': 'copies of {name}',
      'untaken.place': 'position of {name}',
      'untaken.material': 'material {name}',
      'untaken.motion': 'movement of {name}',
      'untaken.close': 'Close'
    },
    zh: {
      'model.editDone': '结束编辑',
      'model.saved': '已保存',
      'model.editLabel': '3D 场景编辑器',
      'model.editFailed': '无法编辑此模型：{reason}',
      'model.viewedLight': '在查看器中选择的灯光尚未设置到场景中。',
      'model.useViewedLight': '使用此灯光',
      'model.leaveViewedLight': '不设置并关闭',
      'untaken.list': '未能保存的更改：{changes}',
      'untaken.mesh': '{name} 的形状',
      'untaken.added': '所添加内容的一部分',
      'untaken.copy': '{name} 的副本',
      'untaken.place': '{name} 的位置',
      'untaken.material': '材质 {name}',
      'untaken.motion': '{name} 的动画',
      'untaken.close': '关闭'
    }
  }
);
