# 配信の手順

[English](self-hosting.md) | **日本語** | [简体中文](self-hosting.zh-CN.md)

アプリを自分のサイトに配信する手順です。アプリは静的ファイルだけで動くため、サーバーのプログラムは必要ありません。普段使うサイトには Cloudflare Workers をおすすめします。

- [Cloudflare Workers に配信する](#cloudflare-workers-に配信する)
- [配信後の確認](#配信後の確認)
- [アドレスを変えるとき](#アドレスを変えるとき)
- [ほかの静的ホスト（GitHub Pages など）](#ほかの静的ホストgithub-pages-など)
- [厳密な構成](#厳密な構成)
- [中継サーバー](#中継サーバー)
- [ビルド時に接続先を追加する](#ビルド時に接続先を追加する)
- [配信する前に自分のデバイスで確認する](#配信する前に自分のデバイスで確認する)
- [ビルドをソースと照合する](#ビルドをソースと照合する)

## Cloudflare Workers に配信する

1. このリポジトリを自分の GitHub に push します。
2. Cloudflare の Workers & Pages → Create → **Import a repository** で、リポジトリを選びます。
3. プロジェクトを次のように設定します。

   | 項目 | 設定 |
   |---|---|
   | Project name | `wrangler.jsonc` の `name` と同じ（`nobackend-llm-client`） |
   | Build command | 空のまま。`wrangler.jsonc` の設定でビルドします |
   | Deploy command | `npx wrangler deploy`（最初の設定のまま） |
   | 環境変数 | なし。`VITE_*_BASE_URL` は開発用なので、設定しないでください |

4. 配信が終わると、`https://<名前>.<アカウント>.workers.dev` で開けます。その後は、`main` に push するたびに更新されます。

次の Cloudflare の機能は**オフにしてください**。ページにスクリプトを追加しますが、アプリの CSP（読み込めるものを制限するヘッダー）がブロックします。

- Web Analytics
- Rocket Loader
- Email Address Obfuscation
- Zaraz

Cloudflare Pages にも配信できます。ビルドコマンドは `npm run build`、出力ディレクトリは `dist` です。

## 配信後の確認

1. 次のコマンドで、CSP がそれぞれ 1 行だけ表示されることを確認します。表示されないときは、`dist/_headers` が使われていません。`/vault/` は API キーを保存するキー金庫のページで、`connect-src` に LLM の API が並びます。

   ```bash
   curl -sI https://<サイト>/ | grep -i content-security-policy
   curl -sI https://<サイト>/vault/ | grep -i content-security-policy
   ```

2. サイトを開き、開発者ツールのコンソールに CSP のエラーがないことを確認します。
3. 利用上限を設定した API キーを保存し、チャットを送ります。

## アドレスを変えるとき

会話とキーは、開いたアドレスごとに保存されます。`workers.dev` から独自ドメインに移るときなどは、データを移してください。

1. 元のアドレスで「設定 → プライバシーとデータ」を開き、バックアップを書き出します。
2. 新しいアドレスで、バックアップを読み込みます。
3. API キーはバックアップに入らないため、もう一度保存します。

## ほかの静的ホスト（GitHub Pages など）

`npm run build` を実行し、`dist/` を配信します。CSP は HTML にも入るため、`_headers` ファイルに対応していないホストでも使われます。ただし、そのようなホストでは次の保護がなくなります。

- ほかのサイトがページを埋め込むことを防ぐ設定（`frame-ancestors`）
- `nosniff`、`Referrer-Policy`、COOP のヘッダー
- PDF を処理する Worker の CSP

`<ユーザー名>.github.io/<リポジトリ名>/` のように、ドメインの直下ではない場所に配信するときは、パスを指定してビルドします。

```bash
VITE_BASE_PATH=/<リポジトリ名>/ npm run build
```

**`<ユーザー名>.github.io` の下のサイトは、保存したデータを共有します。** 自分のほかのリポジトリのサイトで動くスクリプトが、会話と API キーを読めます。アプリ専用のドメインを使ってください。

## 厳密な構成

標準の構成では、キー金庫（`/vault/`）と取得用ページ（`/fetch/`）をアプリと同じサイトから配信します。取得用ページは、Web のページとファイルを取得する画面です。この構成では、アプリの中で不正なスクリプトが動くと（XSS）、API キーを読まれる可能性があります。データを任意のアドレスに送られる可能性もあります。

2 つを別のサイトに分けると、不正なスクリプトは API キーの値を読めず、取得用ページを悪用することもできません。ただし、キー金庫を通してキーを使うことはできます。どちらの構成でも、利用上限を設定したキーを使ってください。

```bash
# キー金庫（dist-vault/ を配信）と取得用ページ（dist-fetch/ を配信）
VITE_APP_ORIGIN=https://app.example.com npm run build:vault
VITE_APP_ORIGIN=https://app.example.com npm run build:fetch
# アプリ（dist/ を配信）
VITE_VAULT_URL=https://vault.example.com/ VITE_FETCH_URL=https://fetch.example.com/ npm run build
```

Cloudflare Pages では、プロジェクトを 3 つ作り、それぞれにビルドコマンド、出力ディレクトリ、上の環境変数を設定します。

- 3 つのサイトは、同じ独自ドメインのサブドメインにします。`*.workers.dev` や `*.pages.dev` のサイトを組み合わせると、ブラウザがキー金庫の保存領域を分けることがあります。`*.github.io` では、同じユーザーのサイトを分けられません。
- アプリのプレビュー用のアドレスでは、キー金庫を使えません。
- 標準の構成から変更すると、API キーをもう一度保存する必要があります。

## 中継サーバー

ブラウザからの取得を許可していないサイトを、モデルが読めるようにする追加のサーバーです。[取得できないサイト](guide.ja.md#取得できないサイト)で困ったときにだけ用意します。自分の Cloudflare アカウントで動かします。

1. `relay/wrangler.jsonc` の `ALLOWED_ORIGINS` に、アプリのオリジン（`https://app.example.com` の形）を書きます。厳密な構成では、取得用ページのオリジンを書きます。
2. 中継サーバーを配信します。

   ```bash
   (cd relay && npx wrangler deploy)
   ```

3. 中継サーバーのアドレスを指定して、アプリをビルドし、もう一度配信します。厳密な構成では、`build:fetch` にも同じ値を指定します。

   ```bash
   VITE_FETCH_RELAY_URL=https://nobackend-fetch-relay.<アカウント>.workers.dev npm run build
   ```

   Cloudflare でアプリをビルドしている場合は、`VITE_FETCH_RELAY_URL` をプロジェクトのビルド用の環境変数に設定し、もう一度デプロイします。

中継サーバーは公開された https のアドレスにだけ接続し、内容を保存しません。Cookie とヘッダーも転送しません。

**中継サーバーのアドレスは、アプリのコードから誰でも読めます。** ほかの人に使われると、自分の Workers の利用枠が減ります。IP アドレスごとに 1 分 30 回の制限がありますが、Cloudflare は厳密には適用しません。

## ビルド時に接続先を追加する

OpenAI 互換の接続先を、`VITE_CUSTOM_PROVIDERS` に JSON の配列で指定します。キーの送信先をビルド時に固定するため、画面からは追加できません。ただし、自分のデバイスのサーバーは[画面から追加](guide.ja.md#自分のデバイスのサーバー)できます。

```bash
VITE_CUSTOM_PROVIDERS='[{"id":"example","label":"Example","baseUrl":"https://llm.example.com/v1"}]' npm run build
```

| 項目 | 内容 |
|---|---|
| `id` | 半角の小文字、数字、ハイフン |
| `label` | 画面に表示する名前。省略すると `id` を表示 |
| `baseUrl` | https のアドレス。自分のデバイスのサーバーだけは http も可 |
| `keyOptional` | `true` にすると、キーなしで使用可 |
| `publicModels` | `true` にすると、モデル一覧をキーなしで取得 |

接続先のサーバーで、アプリのサイトからの接続（CORS）を許可してください。指定に誤りがあると、ビルドが止まります。

## 配信する前に自分のデバイスで確認する

本番と同じヘッダーを付けて、`http://localhost:4173` で配信します。

```bash
npm run build
npm run preview:csp
```

Cloudflare の実行環境で確認するには、`npx wrangler dev --local` を使います。

## ビルドをソースと照合する

同じコミットを同じ `VITE_*` の値と Node.js 22（`.node-version` のバージョン）でビルドすると、まったく同じファイルになります。配信中のファイルやほかの人のビルドを、自分が読んだソースと照合できます。

```bash
git checkout <コミット>                # 「設定 → 情報」に表示されるコミット
npm ci
npm run -s build:verify > mine.txt     # dist/ をビルドし、全ファイルの SHA-256 を書き出す
diff mine.txt theirs.txt               # 相手が同じ方法で作った一覧と比べる
curl -s https://<サイト>/sw.js | shasum -a 256   # 配信中のファイルを、一覧の行と比べる
```

`sw.js` には、アプリのスクリプトとスタイルシートの名前が入っています。中身は、ファイルごとに同じ方法で照合してください。`lib/` のライブラリは、`sw.js` にフォルダ名だけが入っています。ファイル名は一覧で確認します。値が一覧と違うファイルは、そのソースと `VITE_*` の値からビルドしたものではありません。

厳密な構成では、キー金庫と取得用ページもビルドします。その 2 つの一覧は `node scripts/hashes.mjs dist-vault dist-fetch` で作ります。

### リリースと照合する

バージョンのタグごとに、GitHub のリリースを作ります。リリースには、ビルドの zip、全ファイルの SHA-256 の一覧（`SHA256SUMS`）、このリポジトリでビルドしたことの証明（attestation）があります。

`VITE_*` を指定せずにビルドしたサイトは、リリースと照合できます。[GitHub CLI](https://cli.github.com/) を用意し、空のフォルダで次のコマンドを実行します。`<タグ>` は、「設定 → 情報」に表示されるバージョンの前に `v` を付けたものです。

```bash
R=satoshi826/nobackend-llm-client; W=$R/.github/workflows/release.yml
gh release download <タグ> -R $R
# zip が、このリポジトリの <タグ> からビルドされたこと
gh attestation verify nobackend-llm-client-<タグ>.zip -R $R --signer-workflow $W --source-ref refs/tags/<タグ>
# zip の全ファイルが、一覧と一致すること
unzip -q nobackend-llm-client-<タグ>.zip && shasum -a 256 -c SHA256SUMS
# 配信中のファイルが、どれかのリリースに含まれること
curl -s https://<サイト>/sw.js -o sw.js && gh attestation verify sw.js -R $R --signer-workflow $W
```
