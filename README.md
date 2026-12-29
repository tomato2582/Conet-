# Conet（コネット）

ブラウザで動くAIチャットアプリです。OpenRouter・Gemini・Pollinations・Cloudflare Workers AI・ModelScope・OpenRouter（有料）・NVIDIA・OrcaRouter の無料モデル、Vercel AI Gateway（クレジット）と DeepSeek 公式（有料）に、各自のAPIキーで接続します。画像生成用プロンプト作りのための「ボタン」「ワードバンク」「完全ランダム」などの道具もあります。

- 本番URL: https://conet-panda.vercel.app/
- ホスティング: Vercel（チーム `totoma369147-5478s-projects`、プロジェクト `conet-panda`）
- 関連アプリ: Luma（https://luma-viewer-369.vercel.app/）は別プロジェクト `luma-viewer-369` です。Conet の「Computer Use」タブから連携します。

> ⚠️ 本番のドメイン `conet-panda.vercel.app` は変えないでください。会話履歴・設定・APIキーは、このドメインのブラウザ内（localStorage / IndexedDB）に保存されています。ドメインが変わると、利用者からは全部消えたように見えます。

## ファイルの場所

| パス | 役割 |
|---|---|
| `index.html` | 画面の全体（HTMLとCSS）。末尾の `<style id=v36>` が最新の追加スタイル |
| `app.js` | 画面の動き（会話・設定・モデル選択・ワードバンク・ストリーミング表示・バックアップなど） |
| `markdown.js` | 回答の Markdown をブロックに分けて画面用の要素にする |
| `store.js` | 会話の保存（IndexedDB）、旧保存先からの移行、別タブとの同期 |
| `computer.js` | 「Computer Use」タブ（Luma との連携） |
| `api/chat.js` | AI提供元への中継。ストリーミング、再試行、モデル一覧、接続確認、バックグラウンド生成 |
| `api/result.js` | バックグラウンド生成の結果取得・停止要求 |
| `pixai.js` | コードブロックの下の「PIXAIで生成」ボタン、結果の表示、PixAI設定の画面 |
| `api/pixai.js` | PixAI API v2 への中継（作成・進み具合・モデルとLoRAの検索・キーの確認） |
| `api/search.js` | Web検索（Tavily / DeepSeek）中継 |
| `api/name.js` | Luma 用：写真の名前付け（DeepSeek） |
| `api/cleanup.js` | 7日を過ぎた結果の削除（毎日 cron で実行） |
| `owner.js` | サーバー側の共通処理（ブラウザごとの保存フォルダ、オーナー判定） |
| `vercel.json` | 関数の実行時間、cron、セキュリティヘッダー |
| `manifest.webmanifest`, `conet-*.png` | PWA 用 |
| `tests/` | 自動テスト（`npm test`） |
| `scripts/dev-server.js` | ローカル確認用サーバー（偽AIモードあり） |
| `docs/ARCHITECTURE.md` | 仕組みの詳しい説明（データの流れ、保存場所、APIの仕様） |
| `CHANGELOG.md` | 変更履歴 |

ビルド工程はありません。書いたファイルがそのまま配信されます。

## ローカルで動かす

```bash
npm install          # 初回のみ（Vercel Blob 用。テストとモック確認だけなら不要）
npm test             # api/chat.js の自動テスト（外部APIは呼びません）
node scripts/dev-server.js --mock   # http://localhost:4000 を偽AIで確認
```

モックでは、キーに `bad` と入れると無効なキー扱い、それ以外は有効です。OpenRouter に3つの偽モデル（思考あり／混雑→再試行／404）が出ます。ローカルではバックグラウンド生成が使えないので、アプリ設定で「バックグラウンドで生成」をオフにしてください。

## 公開（デプロイ）

1. 変更を `main` に push します。
2. Vercel プロジェクトを GitHub と連携している場合は、push で自動デプロイされます（連携は Vercel ダッシュボード → `conet-panda` → Settings → Git）。
3. 連携していない場合は、Vercel CLI で `vercel deploy`（プレビュー）、確認後に `vercel deploy --prod` を実行します。
4. 画面のファイルを変えたら、`index.html` の末尾にある `app.js?v=36` などの数字を上げます（ブラウザのキャッシュ対策）。

公開前には、プレビューURLで画面を開き、送信・停止・設定保存が動くことを確認してください。

## 環境変数（Vercel に設定済み。値は絶対にコードへ書かない）

| 名前 | 用途 |
|---|---|
| `BLOB_READ_WRITE_TOKEN` | バックグラウンド生成の結果を Vercel Blob に保存 |
| `CRON_SECRET` | `/api/cleanup` を cron 以外から呼べないようにする |
| `CONET_OWNER_CODE` | オーナー判定の署名用 |

AIのAPIキーはサーバーに保存しません。利用者のブラウザ内に暗号化して保存し、送信のたびに `Authorization` ヘッダーで渡します。
