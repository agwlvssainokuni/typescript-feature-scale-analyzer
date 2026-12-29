# typescript-feature-scale-analyzer（fsa）

[![CI](https://github.com/agwlvssainokuni/typescript-feature-scale-analyzer/actions/workflows/ci.yml/badge.svg)](https://github.com/agwlvssainokuni/typescript-feature-scale-analyzer/actions/workflows/ci.yml)

TypeScript のプログラムの**機能ごとのコード規模**（code・comment・blank の行数）を数えるコマンドラインのツールです。主に、React と React Router で作った画面のアプリを対象にします。

機能を画面のルートか関数で定義すると、そこから呼び出しをたどって、ソースの全行を機能に割り振ります。複数の機能が使うコードは、使う機能の数で等しく分けます。型・定数・画面の文言も、使う機能に割り振ります。

- **総量が合います**：「各機能の合計 ＋ 未到達などの枠 ＝ ソースの全体の行数」を、実行のたびに正確な分数で確かめます。
- **推測しません**：呼び出し先が決まらないところは、未解決としてレポートに並べます。
- **手元だけで終わります**：解析するプロジェクトは読むだけで、ビルドもせず、コードや結果を外部へ送りません。

> 版は 0.1.0 です。引数・定義・出力の形は、互換のない変更が入ることがあります。

## 使い方

Node.js 24 以上が要ります。ビルドは要りません。

```sh
git clone https://github.com/agwlvssainokuni/typescript-feature-scale-analyzer.git
cd typescript-feature-scale-analyzer
npm ci
```

付属の小さなアプリで試せます。

```sh
node src/cli.ts analyze \
  --project-root test/fixtures/react-app \
  --entrypoints test/fixtures/react-app/entrypoints.yaml
```

`fsa-out/<実行 ID>/report.md` に、次のような表ができます（列は一部です）。

| 機能 | 説明 | code | comment | blank | 到達した単位 |
| --- | --- | ---: | ---: | ---: | ---: |
| CUSTOMERS | 顧客一覧 | 33.08 | 5.33 | 6.33 | 5 |
| ORDERS | 受注一覧 | 57.58 | 8.33 | 9.33 | 7 |

### 自分のプロジェクトを測る

1. 測るプロジェクトの依存を入れておきます（`npm ci` など）。型の情報がないと、たどれない呼び出しが増えます。
2. 機能の定義を YAML で書きます。

   ```yaml
   schemaVersion: "1.0"
   features:
     - featureId: orders
       description: 受注の一覧と詳細
       routes:                 # 画面のルートで書く
         - path: /orders
         - path: /orders/:id
     - featureId: export
       units:                  # 関数で書く（<相対パス>#<名前>）
         - src/features/export/exportCsv.ts#exportCsv
   ignoredRoutes:              # わざとどの機能にも入れないルート
     - path: "*"
   excludes:                   # 数えないファイル
     - e2e/**
     - vite.config.ts
   ```

3. `tsconfig.json` のあるディレクトリを `--project-root` に指定して実行します。

   ```sh
   node src/cli.ts analyze --project-root ../my-app --entrypoints my-app.yaml
   ```

| 引数 | 意味 | 既定 |
| --- | --- | --- |
| `--project-root` | 解析するプロジェクトのディレクトリ（必須） | |
| `--entrypoints` | 機能の定義の YAML（必須） | |
| `--output-dir` | 出力先 | `./fsa-out` |
| `--exclude` | 数えないファイルの glob。何度でも書ける | なし |

終了コードは、0 が正常、1 が入力の誤り、2 が総量の不一致、3 が内部エラーです。

実際のアプリの定義の例が [`samples/`](samples/) にあります。

## 結果の見方

まず、レポートの次の 2 か所を確かめてください。

- **3 章の「未到達のファイル」**：どの機能からも届かなかったコードです。使っていないコードのほか、アプリの枠（共通のレイアウトなど）や、割り当て忘れた画面のコードも入ります。
- **4 章の「要確認」**：割り当て忘れたルート、見つからなかった起点、呼び出し先を決められなかったところです。定義を直して測り直すと、未到達が減ります。

読めないルートの書き方などの制限は、仕様書の[制限](docs/specification.md#13-制限)にあります。

## 文書

- [仕様書](docs/specification.md)：定義の書き方、数え方、出力の形式、警告、制限

## 開発

```sh
npm run typecheck   # 型の確かめ
npm test            # テスト
```

`main` への push とプルリクエストで、同じ検査を Linux の Node.js 24 と 26 で流します。

## ライセンス

[Apache License 2.0](LICENSE)
