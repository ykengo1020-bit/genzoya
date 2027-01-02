# Genzoya

ブラウザだけで動くRAW現像アプリ。写真はブラウザの中で処理し、ClaudeやChatGPTにはURLを貼るだけでつながります。

**使う: https://ykengo1020-bit.github.io/genzoya/**

## 構成

| 場所 | 役割 |
|---|---|
| `site/` | アプリ本体。ビルド不要の静的サイトで、GitHub Pagesにそのまま置ける |
| `relay/` | AIと、開いているタブをつなぐMCP中継(Cloudflare Workers)。写真も設定も保存しない |
| `site/js/params.js` | 調整項目の唯一の定義。GUI、描画、MCPがすべてここを読む |
| `site/js/heal.js` | 「消す」の計算。縮小画像で写し元を決め、GPUが元の解像度で写す。元画像は控えから完全に戻せる |
| `site/js/geom.js` | 切り抜き、回転、遠近、ゆがみの座標変換。描画とマウス操作が同じ式を使う |
| `site/js/mask.js` | 選択範囲の計算。なげなわ、似た色、広げる、ぼかす、輪郭線 |
| `site/js/layers.js` | 文字と図形のレイヤーを画像にする |
| `site/js/match.js` | 重ねた写真を周りになじませる値の計算。光の色、明るさ、ピント、粒子の差を測る |
| `site/js/studio.js` | 変形、選択、レイヤーの画面と操作 |
| `site/js/store.js` | 選択範囲と重ねた写真の保存(ブラウザ内のIndexedDB)。編集内容には番号だけを持つ |
| `site/js/subject-worker.js` | 被写体の自動選択。ブラウザの中だけで動き、写真は送らない |
| `site/vendor/ormbg/` | 被写体を見分けるモデル ormbg(Apache-2.0、44MB)。初めて使うときだけ読み込む |
| `site/vendor/ort/` | モデルを動かす ONNX Runtime Web(MIT) |
| `tools/` | 開発用サーバーと、サンプルRAWの生成 |

処理の流れ: LibRaw(WASM)で16bitリニア(Rec.2020)に展開 → WebGL2で現像。ホワイトバランスはカメラの色行列を使ってセンサーの色空間で掛け直す。

## 手元で動かす

```
npm --prefix relay install
npm --prefix relay run dev
node tools/serve.mjs
```

http://localhost:5173 を開く。Claude Codeからは、画面の「AIとつなぐ」に出るコマンドで接続できる。

## 公開する

1. このフォルダをGitHubリポジトリの `main` にpushする
2. リポジトリの Settings → Pages → Source を「GitHub Actions」にする

## AI接続を有効にする

GitHub PagesだけではMCPサーバーを動かせないので、中継をCloudflare(無料枠で可)に置く。

1. `npm --prefix relay run deploy`(フォルダ名に日本語が入っているとwranglerが落ちることがある。その場合は `relay` と `site/js` を英字だけの場所に写して実行する)
2. 表示された `https://genzoya-mcp.….workers.dev` を `site/js/config.js` の `PRODUCTION` に書く
3. pushする(`workers.dev` 以外のドメインを使う場合は `site/index.html` のCSPにも追加する)

## Claude in Chromeなど、画面を操作するAIで使う

接続用のURLは不要。サイトを開いて頼むだけでよい。

- 「調整」タブの一番下の「まとめて入力」に `露光量 +0.5` のような行かJSONを書くと、一度に適用できる
- ページのJavaScriptからは `genzoya.set({ exposure: 0.5, highlights: -40 })`。適用後の設定と明るさの統計が返る
- 項目名と範囲は `site/js/params.js` を参照

## 安全のしくみ

- 接続URLは推測できない128bitのID。URLを知る人は写真の縮小版を見て編集できるため、秘密として扱う。「URLを作り直す」で無効にできる
- タブの側は、URLには載らない別の鍵で認証するので、URLだけではタブになりすませない
- AIに渡るのは縮小画像、撮影情報、調整値だけ。RAW本体と位置情報は渡さない
