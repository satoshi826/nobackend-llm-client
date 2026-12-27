// Texts of the key vault page (views, results and errors). The language comes from the lang URL parameter (main.ts).
import { defineMessages } from '../src/lib/i18n';

export const t = defineMessages(
  {
    // ---- Shared ----
    'common.cancel': 'キャンセル',
    'common.delete': '削除',
    'common.unsupportedProvider': '未対応の接続先です。',
    'common.stopped': '停止しました。',
    'common.connectFailed': '接続できませんでした。ネットワーク接続を確認してください。',
    'common.embedOnly': 'このページはアプリに埋め込まれて使われます。直接開いても操作できません。',

    // ---- One provider's key ----
    'key.sameOrigin': 'キーはこのブラウザ内のキー保管領域に保存されます（アプリと同じオリジン）。キー金庫を別オリジンに置くと、さらに安全になります。',
    'key.isolated': 'このフォームはキー金庫（{host}）の中にあります。入力したキーはアプリ本体には渡りません。',
    'key.optional': 'キーは任意です。サーバーが求める場合だけ設定します。',
    'key.registered': '登録済みのキー',
    'key.registeredLast4': '登録済みのキー: ••••{last4}',
    'key.hosts': '送信先: {hosts}',
    'key.deleted': 'キーを削除しました。',
    'key.deleteWarning': '{name} の API キーを削除します。元に戻せません。',
    'key.deleteProviderWarning': '{name} の API キーを削除し、接続先からも外します。元に戻せません。',
    'key.show': '表示',
    'key.hide': '隠す',
    'key.placeholder': '{name} の API キーを貼り付け',
    'key.label': '{name} の API キー',
    'key.replace': 'キーを差し替える',
    'key.save': '確認して保存',
    'key.plainNoteBrowser': 'このブラウザに保存します。',
    'key.plainNoteVault': 'この金庫に保存します。',

    // ---- Deleting all keys ----
    'clear.title': 'すべてのキーを削除',
    'clear.note': '保存されているすべての API キーを削除します。元に戻せません。',
    'clear.warning': 'すべての API キーを削除し、キーが必要な接続先も外します。元に戻せません。',
    'clear.done': 'すべてのキーを削除しました。',

    // ---- Store results and errors ----
    'store.enterKey': 'キーを入力してください。',
    'store.unavailable': 'ブラウザの保存領域を使えませんでした。空き容量を確認し、ページを再読み込みしてください。',
    'store.saved': 'キーを保存しました。',
    'store.hostMismatch': '{name} のキーは {host} にしか送れません。',
    'store.pathMismatch': '{name} のキーは、このアプリが使う {host} の API にしか送れません（{path} は対象外です）。',
    'store.noKey': '{name} のキーが設定されていません。キーを設定してください。'
  },
  {
    en: {
      'common.cancel': 'Cancel',
      'common.delete': 'Delete',
      'common.unsupportedProvider': 'This provider is not supported.',
      'common.stopped': 'Stopped.',
      'common.connectFailed': 'Could not connect. Check your network connection.',
      'common.embedOnly': 'This page is embedded in the app. It does nothing when opened directly.',

      'key.sameOrigin': 'Keys are stored in a key storage area in this browser (same origin as the app). Putting the key vault on a separate origin makes it even safer.',
      'key.isolated': 'This form is inside the key vault ({host}). The key you enter is never passed to the app itself.',
      'key.optional': 'A key is optional. Set one only if the server asks for it.',
      'key.registered': 'Saved key',
      'key.registeredLast4': 'Saved key: ••••{last4}',
      'key.hosts': 'Sent to: {hosts}',
      'key.deleted': 'Key deleted.',
      'key.deleteWarning': 'This deletes the {name} API key. This can’t be undone.',
      'key.deleteProviderWarning': 'This deletes the {name} API key and removes {name} from your providers. This can’t be undone.',
      'key.show': 'Show',
      'key.hide': 'Hide',
      'key.placeholder': 'Paste your {name} API key',
      'key.label': '{name} API key',
      'key.replace': 'Replace key',
      'key.save': 'Check and save',
      'key.plainNoteBrowser': 'The key is saved in this browser.',
      'key.plainNoteVault': 'The key is saved in this vault.',

      'clear.title': 'Delete all keys',
      'clear.note': 'This deletes every saved API key. This can’t be undone.',
      'clear.warning': 'This deletes every API key and removes the providers that need one. This can’t be undone.',
      'clear.done': 'Deleted all keys.',

      'store.enterKey': 'Enter a key.',
      'store.unavailable': 'Couldn’t use the browser’s storage. Check the free space and reload the page.',
      'store.saved': 'Key saved.',
      'store.hostMismatch': 'The {name} key can only be sent to {host}.',
      'store.pathMismatch': 'The {name} key can only be sent to the {host} APIs this app uses ({path} is not one of them).',
      'store.noKey': 'The {name} key is not set. Set the key.'
    },
    zh: {
      'common.cancel': '取消',
      'common.delete': '删除',
      'common.unsupportedProvider': '不支持此服务商。',
      'common.stopped': '已停止。',
      'common.connectFailed': '无法连接。请检查网络连接。',
      'common.embedOnly': '此页面需嵌入应用中使用。直接打开时无法操作。',

      'key.sameOrigin': '密钥保存在此浏览器内的密钥存储区（与应用同源）。将密钥保险库放在单独的源上会更安全。',
      'key.isolated': '此表单位于密钥保险库（{host}）中。输入的密钥不会传给应用本身。',
      'key.optional': '密钥可选。仅在服务器要求时设置。',
      'key.registered': '已保存的密钥',
      'key.registeredLast4': '已保存的密钥：••••{last4}',
      'key.hosts': '发送到：{hosts}',
      'key.deleted': '已删除密钥。',
      'key.deleteWarning': '将删除 {name} 的 API 密钥。此操作无法撤销。',
      'key.deleteProviderWarning': '将删除 {name} 的 API 密钥，并移除该服务商。此操作无法撤销。',
      'key.show': '显示',
      'key.hide': '隐藏',
      'key.placeholder': '粘贴 {name} 的 API 密钥',
      'key.label': '{name} 的 API 密钥',
      'key.replace': '替换密钥',
      'key.save': '验证并保存',
      'key.plainNoteBrowser': '将保存在此浏览器中。',
      'key.plainNoteVault': '将保存在此保险库中。',

      'clear.title': '删除所有密钥',
      'clear.note': '将删除所有已保存的 API 密钥。此操作无法撤销。',
      'clear.warning': '将删除所有 API 密钥，并移除需要密钥的服务商。此操作无法撤销。',
      'clear.done': '已删除所有密钥。',

      'store.enterKey': '请输入密钥。',
      'store.unavailable': '无法使用浏览器的存储空间。请检查剩余空间，然后刷新页面。',
      'store.saved': '已保存密钥。',
      'store.hostMismatch': '{name} 的密钥只能发送到 {host}。',
      'store.pathMismatch': '{name} 的密钥只能发送到本应用使用的 {host} API（{path} 不在其中）。',
      'store.noKey': '{name} 的密钥未设置。请设置密钥。'
    }
  }
);
