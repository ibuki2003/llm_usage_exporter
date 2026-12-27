# llm_usage_exporter

Codex と Claude のサブスクリプション使用量(レート制限の消費率とリセット時刻)を、Prometheus メトリクスと JSON で公開する exporter。

## 使い方

[Deno](https://deno.com/) が必要。

```sh
cp config.example.yaml config.yaml
deno task start
```

別の場所の設定を使うときは `deno task start <path>` のように渡す。

設定項目は [config.example.yaml](config.example.yaml) を参照。

- **Codex**: ログイン済みの `codex` CLI を使う。
- **Claude**: `claude /login` が保存した認証情報を使う。設定に `claude` セクションがあるときだけ有効。トークンは更新しないので、期限が切れたら Claude Code などでファイルを更新する必要がある。

認証機能はなく、既定では全インターフェースで待ち受ける。必要に応じて `host` を絞ること。

## エンドポイント

| パス | 内容 |
|---|---|
| `/metrics` | Prometheus 形式。`codex_*` と `claude_quota_*` |
| `/usage` | JSON 形式(下記) |
| `/healthz` | プロセスが動いていれば 200 |
| `/readyz` | Claude が有効なのに認証情報を読めないとき 503 |

使用量はアクセス時に取得し、`cache_ttl_seconds` の間は再利用する。

### `/usage`

```json
{
  "codex": {
    "usage": {
      "rate_limit": {
        "primary_window": {
          "used_percent": 12,
          "reset_at": 1798401600,
          "limit_window_seconds": 18000
        },
        "secondary_window": {
          "used_percent": 40,
          "reset_at": 1798900000,
          "limit_window_seconds": 604800
        }
      },
      "credits": { "has_credits": true, "unlimited": false, "balance": "3.5" }
    },
    "error": null,
    "fetched_at": 1798382254.555
  },
  "claude": {
    "usage": {
      "five_hour": { "used_percent": 37, "reset_at": 1798401600.123 },
      "seven_day": { "used_percent": 5.5, "reset_at": 1798900000 }
    },
    "error": null,
    "fetched_at": 1798382254.581
  }
}
```

トップレベルは取得元ごとに分かれる。`claude` は無効ならキーごと存在しない。

| フィールド | 意味 |
|---|---|
| `usage` | 使用量。返せる値がなければ `null` |
| `error` | 直近の取得に失敗していればその概要、正常なら `null`。詳細はログに出る |
| `fetched_at` | `usage` を取得した時刻 |

- 時刻はすべて Unix 秒で、小数を含むことがある。`used_percent` は 0〜100(`/metrics` の `claude_quota_utilization` は 0〜1)。
- `usage` の中の項目は、上流が値を返さなければ省略される。
- `codex.usage` の枠の長さは `limit_window_seconds` で判別する。`credits.balance` は文字列。
- `claude.usage` のキーは上流 API の枠の名前そのままで、増減しうる。
- 取得に失敗すると、`codex` は `usage` が `null` になる。`claude` は最後に成功した値を残すので、`error` と `usage` が同時に入ることがある。
- どの取得元にも `usage` がないときだけ 502 を返す(本文の形は同じ)。

## 構成

取得元ごとのディレクトリが、取得・キャッシュ・メトリクスへの変換を受け持つ。HTTP 層は共通の `Collector` インターフェースだけに依存する。

- `main.ts`: 起動と終了、各部品の組み立て
- `config.ts`: 設定の検証と既定値
- `handler.ts`: HTTP エンドポイント
- `collector.ts`: 取得元の共通インターフェース
- `codex/`: `codex app-server` を子プロセスとして起動し、JSON-RPC で取得
- `claude/`: Anthropic の OAuth usage API から取得

Claude 対応は [claude-quota-exporter](https://github.com/jewzaam/claude-quota-exporter) を参考にした。
