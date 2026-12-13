// Texts of what running code keeps in this browser (Settings → Running code)
import { defineMessages } from '../../../lib/i18n';

export const t = defineMessages(
  {
    'title': 'このブラウザに保存するもの',
    'footer': '削除すると、次に使うときにまたダウンロードします（Python は先に確認します）。',
    'none': '{version}・{total}・ダウンロードしていません',
    'part': '{version}・{total} のうち {bytes} をダウンロード済み',
    'all': '{version}・{bytes}・ダウンロード済み',
    'download': 'すべてダウンロード',
    'downloadLabel': '{name} をすべてダウンロード',
    'cancel': 'キャンセル',
    'cancelLabel': '{name} のダウンロードをキャンセル',
    'remove': '削除',
    'removeLabel': '{name} を削除',
    'failed': '{name} をダウンロードできませんでした（{detail}）。もう一度試してください。',
    'threeHelp': 'ページやコードが import したときに、自動でダウンロードします。3D モデルの表示にも使います。',
    'gltfHelp': 'gltf-transform コマンドと 3D モデルの確認に使い、初めて使うときに自動でダウンロードします。',
    'packages': 'パッケージ（{n}）',
    'pythonHelp': '初めて使うときに、Python を入れるか確認します。パッケージ（numpy、pandas など）は、import したときに自動で入れます。'
  },
  {
    en: {
      'title': 'Kept in this browser',
      'footer': 'Once removed, it downloads again the next time it is used (Python asks first).',
      'none': '{version} · {total} · not downloaded',
      'part': '{version} · {bytes} of {total} downloaded',
      'all': '{version} · {bytes} · downloaded',
      'download': 'Download all',
      'downloadLabel': 'Download all of {name}',
      'cancel': 'Cancel',
      'cancelLabel': 'Cancel downloading {name}',
      'remove': 'Remove',
      'removeLabel': 'Remove {name}',
      'failed': '{name} could not be downloaded ({detail}). Try again.',
      'threeHelp': 'Downloads by itself when a page or code imports it. The 3D view of models uses it too.',
      'gltfHelp': 'Used by the gltf-transform command and to check 3D models; downloads by itself the first time it is used.',
      'packages': 'Packages ({n})',
      'pythonHelp': 'Asks before installing Python the first time. Packages (numpy, pandas and more) install by themselves when code imports them.'
    },
    zh: {
      'title': '保存在此浏览器中的内容',
      'footer': '移除后，下次使用时会重新下载（Python 会先询问）。',
      'none': '{version} · {total} · 未下载',
      'part': '{version} · 已下载 {bytes}，共 {total}',
      'all': '{version} · {bytes} · 已下载',
      'download': '全部下载',
      'downloadLabel': '全部下载 {name}',
      'cancel': '取消',
      'cancelLabel': '取消下载 {name}',
      'remove': '移除',
      'removeLabel': '移除 {name}',
      'failed': '无法下载 {name}（{detail}）。请重试。',
      'threeHelp': '页面或代码 import 它时会自动下载。查看 3D 模型时也会用到。',
      'gltfHelp': '用于 gltf-transform 命令和检查 3D 模型，首次使用时会自动下载。',
      'packages': '软件包（{n}）',
      'pythonHelp': '首次使用时会询问是否安装 Python。代码 import 软件包（numpy、pandas 等）时会自动安装。'
    }
  }
);
