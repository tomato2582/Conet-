# Conet の仕組み

## 全体像

```
ブラウザ（index.html + app.js + computer.js）
   │  POST /api/chat   Authorization: Bearer <利用者のAPIキー>
   ▼
Vercel Functions（api/*.js, Node.js, CommonJS）
   │  OpenAI互換の /chat/completions をストリーミングで中継
   ▼
OpenRouter / Gemini / Pollinations / NVIDIA / OrcaRouter / Vercel AI Gateway / DeepSeek
```

- フレームワークもビルドもありません。静的ファイル＋ `api/` の関数だけです。
- APIキーはサーバーに保存しません。ブラウザの IndexedDB `conet-vault` に AES-GCM で暗号化して保存し、送信ごとにヘッダーで渡します。

## 提供元（api/chat.js の `routes`）

| キー名 | 提供元 | ベースURL | 備考 |
|---|---|---|---|
| `orKey` | OpenRouter | `https://openrouter.ai/api/v1` | 無料モデル（`:free` かつ料金0）だけ許可。`HTTP-Referer`/`X-Title` を付与 |
| `nvKey` | NVIDIA | `https://integrate.api.nvidia.com/v1` | `/models` に料金情報が無いので、IDで会話用でないモデル（embed, rerank, guard…）を除外 |
| `ocKey` | OrcaRouter | `https://api.orcarouter.ai/v1` | `orcarouter/free` |
| `gmKey` | Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | 無料枠のモデルだけ。一覧は本来の API（`/v1beta/models`, `x-goog-api-key`）から読み、料金ページ（`pricing.md.txt`、12時間キャッシュ）で Free Tier が Free of charge のモデルと Gemma に絞る。TTS・Live・画像などは除外 |
| `plKey` | Pollinations | `https://gen.pollinations.ai/v1` | `paid_only` を除き、単価0（完全無料）と 🌱クエストクレジットで使えるモデルだけ。停止中・エージェント・特化型と、有料のコミュニティモデルは除外。残りは `/account/balance` |
| `vgKey` | Vercel AI Gateway | `https://ai-gateway.vercel.sh/v1` | クレジット消費。料金と無料クレジット可否を表示 |
| `dsKey` | DeepSeek公式 | `https://api.deepseek.com` | 有料。`deepseek-flash` と `deepseek-v4-pro` のみ。思考レベル `low/high/max` |

## /api/chat の動き

リクエスト本文（JSON）の主な項目：

| 項目 | 意味 |
|---|---|
| `provider` | `orKey` などのキー名 |
| `model` | モデルID |
| `messages` | OpenAI形式の会話 |
| `think` / `effort` | 思考モードのオン・オフ／DeepSeek の思考レベル |
| `limit` | 最大出力トークン（1024/2048/4096/8192） |
| `maxRounds` | 自動継続・作り直しの上限（0〜4、省略時4） |
| `catalog: true` | モデル一覧だけ返す |
| `check: true` | 接続確認だけ行う |
| `job`, `live`, `extra` | バックグラウンド生成（下記） |

処理の順番：

1. **モデル一覧の確認**（DeepSeek以外）。提供元の `/models` を見て、無料の会話モデルか確かめます。
   - 一覧は関数インスタンス内で **10分キャッシュ** します（キーごと）。
   - 取得に失敗したら最大3回まで再試行します（429/5xx/通信エラー）。それでも駄目なら6時間以内の古い一覧を使います。
   - それも無い場合、`openrouter/free` や `…:free` など無料と分かるIDなら送信を続けます。そうでなければエラーを返します。
2. **生成**。`/chat/completions` を `stream:true` で呼び出します。
   - 429・5xx・通信エラー・90秒たっても応答が始まらない場合は、**同じキーで最大3回**、0.8秒→2.5秒と待って再試行します（`Retry-After` があれば従います）。OpenRouter の「1日の上限」は再試行しません。
   - 受信が150秒止まったら打ち切ります。
   - 失敗したキーは、次のキー（同じ提供元に複数登録した場合）に切り替えます。
3. **ブラウザへの送信**（Server-Sent Events）。1行ずつ `data: {...}` を送ります。

| イベント | 意味 |
|---|---|
| `{"phase":"waiting"}` | 応答待ち |
| `{"phase":"thinking"}` | 思考が始まった |
| `{"reasoning":"..."}` | 思考の本文（少しずつ） |
| `{"thinkMs":1234}` | 思考にかかった時間（回答本文が始まった時点） |
| `{"phase":"retrying","attempt":2,"status":429}` | 再接続中（429 なら混雑） |
| `{"phase":"adjusting"}` | 受け付けられなかった任意の設定を外して送り直し中 |
| `{"phase":"searching"}` | 提供元側でWeb検索中 |
| `{"choices":[{"delta":{"content":"..."}}]}` | 回答本文 |
| `{"usage":{...}}` | トークン使用量（1回の受信が終わるたびに、それまでの合計） |
| `{"error":"..."}` | エラー（日本語の説明つき） |
| `{"heartbeat":true}` | 生存確認（バックグラウンド時 12秒ごと） |
| `[DONE]` | 終了 |

思考の取り出し元：`delta.reasoning`（OpenRouter）、`delta.reasoning_content`（DeepSeek/NVIDIA）、`delta.reasoning_details`、本文先頭の `<think>…</think>`（Qwen系など）。

エラー時（バックグラウンドでない場合）は HTTP ステータスと `{"error":"説明"}` を返します。画面はこの説明をそのまま表示します。

## Cloudflare Workers AI（cfKey）

キーは `アカウントID:APIトークン` の1つの文字列で保存・送信し、`cfAccess` が接続先URLと認証ヘッダーに分ける。一覧は `/ai/models/search`（思考・画像・料金・文脈長・終了予定は `properties`）。有料の支払い方法が必要なモデルは料金ページの注記から読む（`cfPaidIds`）。`max_tokens` を省くと短く切れるため、未指定なら文脈長の4分の1（最大16384）を送る。料金は `meta.cost.unit='neurons'` とし、画面で1 Neuron = $0.000011 として換算する。

## ModelScope（msKey）

接続先は国際版 `api-inference.modelscope.ai`。`/models` は鍵なしで取れるがIDだけなので、画像対応などは `modelscope.ai/api/v1/models/{id}` の `Tasks` で確かめる（`msTask`）。`:` を含むIDは外部の提供元向けなので除外。公開一覧には呼び出せないモデルも載るため、実際に使えた `deepseek-ai/` と `Qwen/` だけを表示する。鍵の確認は `openapi/v1/users/me`。消費量は公開されていないため、呼び出し回数（`meta.cost.calls`）を Magicube の幅（1回0.5〜2）で表示する。

## OpenRouter 有料（opKey）

無料側（orKey）とは別のサービス `openrouter-paid`。無料側だけに `provider.max_price=0` を付ける。一覧は料金がかかる文章モデル。画面の `keys('opKey')` は専用キーが無ければ orKey を使う。消費は応答の `usage.cost`、残りは `/credits`（読めなければ `/key` の `limit_remaining`）。

## 通常チャット

`localStorage.conetPlain`。通常チャットで送った発言は `plain:true` を持ち、`messagesFor` は `cfg.plainRules` と `cfg.plainTone` だけを付ける（初回に `rules`／`tone` をコピー。以後は別管理）。続きの生成も同じ扱い。画面は `body.plain` で隠す。

## 会話に使えないモデルの除外

一覧（`catalog:true`）は `{models, hidden}` を返す。`hidden` は「モデルID → 外した理由」。
- `unfit`：専用モデル（`-batch`、分類・検出、画像生成、安全判定、翻訳、コード編集、ツール呼び出し）。選んだまま送っても、提供元に送らず 422 と理由を返す。
- `nvidiaCatalog`：NVIDIA の `/models` には終了したモデルも残るため、公開カタログと名前で照合する。読めないときや大半が一致しないときは使わない。照合の誤りで使えるモデルを止めないよう、送信時には使わない。
- `weak`：直近の成功率（%）。OpenRouter は `/models/{id}/endpoints`、Pollinations は `health` から。90%未満（Pollinations は `degraded`）のとき付ける。

## バックグラウンド生成

アプリ設定「バックグラウンドで生成」がオン（既定）の場合：

1. ブラウザが `job`（UUID）を付けて送信します。
2. サーバーは `waitUntil` で生成を続け、結果を Vercel Blob の `answers/<sha256(ブラウザID)>/<job>.json` に保存します（思考は最大3万文字）。
3. 画面を閉じても生成は続きます。次に開いた時、`/api/result?id=<job>` を8秒ごとに確認して結果を取り込みます。
4. 停止ボタンは `/api/result` に POST して `<job>.stop` を置き、生成側が3秒ごとに確認して止まります。
5. 7日たった結果は `/api/cleanup`（毎日 18:00 UTC の cron）が削除します。

ブラウザID は localStorage `conetBrowser` のランダムUUIDで、`X-Conet-Browser` ヘッダーで送ります。

## ブラウザ内の保存場所

| 場所 | 中身 |
|---|---|
| IndexedDB `conet-chats` | 全会話。1件＝1レコード `{id, at, rev, json}`。思考は1回答あたり最大2万文字まで保存 |
| localStorage `conet`, `conetMoved` | v46 までの会話と、移行済みの印。移行を確かめた後の起動時に `conet` を消す |
| localStorage `conetPretty` | 回答の整形表示のオン・オフ |
| localStorage `conetPix` | PixAIの制作設定（未保存のときは `pixai.js` の `FIRST`）。APIキーは他のキーと同じ暗号化領域の `pixKey` |
| localStorage `conetPrefs` | 設定（カスタム指示、話し方、ボタン、ワードバンク、思考モードなど） |
| localStorage `conetModels` | 選んだモデルの一覧（使えないモデルには `unavailable` と理由 `why`、不調なら成功率 `weak`、動作確認で返事があれば `works` が付く） |
| localStorage `conetChecked` | 選んだモデルが今も使えるかを最後に確かめた時刻（`checkChoices`、半日に1回） |
| localStorage `conetRandom` | 完全ランダムの設定 |
| localStorage `conetBrowser` | ブラウザID |
| localStorage `bg` | バックグラウンド生成のオン・オフ |
| localStorage `conetLastChat`, `conetSelected`, `conetTools`, `conetScale`, `conetNewChatButtons` | 画面の状態 |
| localStorage `conetDraft:<会話ID>` | 入力中の下書き |
| IndexedDB `conet-vault` | 暗号化したAPIキー |
| IndexedDB `conet-images` | 添付画像（`photoId`）と、「続きを書く」用の検索結果（`searchId`）、PixAIの画像（`pix-<mediaId>`） |

## app.js の主な関数

| 関数 | 役割 |
|---|---|
| `submitChat(random)` | 送信の本体。検索→生成→保存まで |
| `consume(response,m)` | SSE を読んで `m.content` / `m.reasoning` / `m.phase` を更新 |
| `mountLive` / `paintLive` | 生成中の表示（思考欄、段階表示、経過時間、文字数）。1秒ごとに更新 |
| `render(el,m)` | 完成したメッセージの表示（コード欄のコピー、思考の過程、やり直しボタン） |
| `paintBody(view,text)` | 生成中の本文。最後の2ブロックより前は確定とし、変わった所だけ描き直す |
| `persist()` | 会話の保存（`store.js` の `save`。変わった会話だけ書く） |
| `imagesFor(history)` | これまでの会話に付けた画像のうち、送るものを選ぶ |
| `complete(chat,m,result)` | 生成完了の処理（バックグラウンドの結果もここ） |
| `regenerate(u)` | 最新の依頼をもう一度生成（編集と同じ仕組みなので「…」から元に戻せる） |
| `pollJobs()` | バックグラウンド結果の確認 |
| `loadModels()` / `drawModels()` | モデル一覧の取得と表示 |
| `addKey(ds)` | APIキー欄と接続確認 |
| `settings(i)` | 設定画面を開く（i はタブ番号） |

## 変更するときの注意

- `index.html` の CSS は何度も追記されてきたため、後ろのブロックほど優先されます。新しいスタイルは末尾の `<style id=v36>` に足してください。
- 画面のファイルを変えたら `index.html` 末尾の `?v=` を上げてください。
- `api/chat.js` を変えたら `npm test` を実行してください。
- 本番ドメインは変えないでください（README 参照）。

## Luma 連携（computer.js）

Conet の「Computer Use」ボタンは Luma（https://luma-viewer-369.vercel.app/#conet）を開き、MessageChannel でつなぎます。
Luma から届いた命名リクエスト（`provider` / `model` / `thinking` を含む）を、Conet に保存されたキーで **Luma の** `/api/name` に転送します。

| Luma の provider | 使う Conet のキー |
|---|---|
| deepseek | dsKey |
| openrouter | orKey |
| venice / custom | なし（Luma 側のキーを使う） |

Luma の `/api/name` は `Origin: https://conet-panda.vercel.app` にだけ CORS を許可しています。Conet の `api/name.js` は旧版互換用（DeepSeek のみ）です。

## PixAI（画像生成）

1. 完成した回答を描画するとき、`ConetPix.attach` が各コードブロックの下にボタンと結果を付ける。
2. 押すと、結果の枠を `m.pix` に保存してから `/api/pixai` に `create` を送る。返ってきた `task` をすぐ保存し、3秒ごと（長引いたら間隔を延ばす）に `task` で確認する。閉じて開き直しても `resume` が続きから確認する。
3. 完了したら画像をブラウザが直接取得し、`conet-images` に保存する（PixAI側の画像はいずれ消えるため）。
4. `create` はクレジットを使うので自動で送り直さない。届いたか分からないときは `state:'unknown'` にして利用者に確認してもらう。

`m.pix` の1件：`{k, code（コード本文の印）, at, state（send/wait/run/done/fail/unknown）, task, ids, urls, files, cost, seed, w, h, n, set, error}`。コード本文が後から変わった結果は、回答の最後に表示する。
顔修正（v1 の `enableADetailer`）・シフト・高速生成は API v2 に項目がない。
