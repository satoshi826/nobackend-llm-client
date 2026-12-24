// UI text of the controls over a 3D model's view (ModelControls.on-use.tsx), apart from the files' so it loads with them
// (Japanese is the reference; see docs/writing.md)
import { defineMessages } from '../../../lib/i18n';

export const t = defineMessages(
  {
    'light.label': '光',
    'light.own': 'ファイルの設定',
    'light.studio': 'スタジオ',
    'light.sky': '空',
    'light.evening': '夕方',
    'light.room': '暗い部屋',
    'light.direction': '光の向き',
    'light.directionValue': '方角 {azimuth}°、高さ {elevation}°',
    'background.plain': '背景を単色にする',
    'clip.label': 'アニメーション',
    'clip.all': 'すべて',
    'clip.unnamed': 'クリップ {n}',
    'clip.play': '再生',
    'clip.pause': '一時停止',
    'turn.label': '視点',
    'turn.front': '正面',
    'turn.right': '右',
    'turn.back': '背面',
    'turn.top': '上',
    'turn.reset': '元の向き'
  },
  {
    en: {
      'light.label': 'Light',
      'light.own': "File's settings",
      'light.studio': 'Studio',
      'light.sky': 'Sky',
      'light.evening': 'Evening',
      'light.room': 'Dark room',
      'light.direction': 'Light direction',
      'light.directionValue': 'direction {azimuth}°, height {elevation}°',
      'background.plain': 'Plain background',
      'clip.label': 'Animation',
      'clip.all': 'All',
      'clip.unnamed': 'Clip {n}',
      'clip.play': 'Play',
      'clip.pause': 'Pause',
      'turn.label': 'View',
      'turn.front': 'Front',
      'turn.right': 'Right',
      'turn.back': 'Back',
      'turn.top': 'Top',
      'turn.reset': 'Reset view'
    },
    zh: {
      'light.label': '灯光',
      'light.own': '文件的设置',
      'light.studio': '影棚',
      'light.sky': '天空',
      'light.evening': '傍晚',
      'light.room': '昏暗房间',
      'light.direction': '灯光方向',
      'light.directionValue': '方位 {azimuth}°，高度 {elevation}°',
      'background.plain': '纯色背景',
      'clip.label': '动画',
      'clip.all': '全部',
      'clip.unnamed': '片段 {n}',
      'clip.play': '播放',
      'clip.pause': '暂停',
      'turn.label': '视角',
      'turn.front': '正面',
      'turn.right': '右侧',
      'turn.back': '背面',
      'turn.top': '顶部',
      'turn.reset': '复位'
    }
  }
);
