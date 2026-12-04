# Bloxd Vercel Proxy

Cloudflare Worker版 `worker.js v8` を Next.js / Vercel Functions 向けに移植した構成です。

## 含まれる機能

- `bloxd.io` のトップページを取得してHTMLへSHIMを注入
- JavaScriptレスポンスへのSHIM注入
- `/__sw.js` のService Worker配信
- `/__p/` のHTTPプロキシ
- `/__ws/` のWebSocket中継（Vercel Functions + `ws`）
- CORS、CookieのDomain除去、不要なCOOP/COEP/CORPヘッダー除去
- `fetch` / `XMLHttpRequest` / `WebSocket` のURL書き換え

## GitHubへ追加するファイル

既存の `bloxd.js` は元コードの保管用として残して構いません。
このプロジェクトのファイルをリポジトリ直下へ追加してください。

```text
bloxd/
├── app/
│   └── [[...path]]/
│       └── route.js
├── package.json
├── next.config.mjs
└── README.md
```

## Vercel側

- Framework Preset: Next.js（自動検出）
- Root Directory: `./`
- Node.js: 22以上
- Fluid Compute: 有効
- WebSocketはVercelのFunction実行時間上限で切断される場合があります。ゲーム側の再接続動作も確認してください。

`maxDuration = 300` は上限を300秒に設定する指定です。実際に利用できる最大時間は契約プラン・プロジェクト設定に従います。

## 動作確認について

WebSocketのアップグレードはVercelランタイム側の機能を使います。通常の `next dev` だけでは本番と同じWebSocket動作を確認できない場合があります。VercelへPreview Deploymentして確認してください。

## 注意

これは元Workerの挙動を維持することを優先した移植版です。Bloxd側の仕様変更、Cookie制約、VercelのFunction実行時間・利用枠によっては追加調整が必要です。長時間のゲーム接続がCloudflare Workersと同じ安定性になることを保証するものではありません。
