# Genzoya

ブラウザだけで動くRAW現像アプリ。写真はブラウザの中で処理し、ClaudeやChatGPTにはURLを貼るだけでつながります。

**使う: https://ykengo1020-bit.github.io/genzoya/**

## 構成

| 場所 | 役割 |
|---|---|
| `site/` | アプリ本体。ビルド不要の静的サイトで、GitHub Pagesにそのまま置ける |
| `relay/` | AIと、開いているタブをつなぐMCP中継(Cloudflare Workers)。写真も設定も保存しない |
| `site/js/params.js` | 調整項目の唯一の定義。GUI、描画、MCPがすべてここを読む |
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

1. `npm --prefix relay run deploy`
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
