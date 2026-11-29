// Texts of lib/fetcher: why nothing was fetched, on a fetch tool's card (the model reads them in English)
import { defineMessages } from '../i18n';

export const t = defineMessages(
  {
    'miss.declined': '取得はキャンセルされました。',
    'miss.stopped': '停止しました。',
    'miss.status': '取得できませんでした（{host} の応答: HTTP {status}）。',
    'miss.unreachable': '取得できませんでした。{host} がブラウザからの取得を許していないか、ネットワークに接続できません。',
    'miss.unreachableRelay': '取得できませんでした。中継サーバーを通しても {host} に接続できません。',
    'miss.tooBig': '取得できませんでした。ファイルが大きすぎます（上限 {max} MB）。',
    'miss.badRedirect': '取得できませんでした。{host} が https 以外のアドレスへ転送しました。',
    'miss.redirects': '取得できませんでした。{host} までの転送が多すぎます。',
    'miss.broken': '取得できませんでした。{host} との接続が途中で切れました。'
  },
  {
    en: {
      'miss.declined': 'Declined by the user.',
      'miss.stopped': 'Stopped by the user.',
      'miss.status': 'HTTP {status} from {host}.',
      'miss.unreachable': "{host} couldn't be reached: it doesn't allow fetching from a browser, or the network is down.",
      'miss.unreachableRelay': "{host} couldn't be reached, through the relay server either.",
      'miss.tooBig': 'The file is larger than {max} MB.',
      'miss.badRedirect': '{host} redirected to an address that is not https.',
      'miss.redirects': 'Too many redirects on the way to {host}.',
      'miss.broken': 'The connection to {host} broke off.'
    },
    zh: {
      'miss.declined': '获取已取消。',
      'miss.stopped': '已停止。',
      'miss.status': '无法获取（{host} 的响应：HTTP {status}）。',
      'miss.unreachable': '无法获取。{host} 不允许从浏览器获取，或者无法连接网络。',
      'miss.unreachableRelay': '无法获取。通过中转服务器也无法连接 {host}。',
      'miss.tooBig': '无法获取。文件过大（上限 {max} MB）。',
      'miss.badRedirect': '无法获取。{host} 转向了一个不是 https 的地址。',
      'miss.redirects': '无法获取。到 {host} 的转向次数过多。',
      'miss.broken': '无法获取。与 {host} 的连接中途断开了。'
    }
  }
);
