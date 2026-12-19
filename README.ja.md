# AGY → Codex (`agy-codex`)

<p>
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ja.md"><strong>日本語</strong></a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p>
  <a href="#30秒クイックスタートコード知識不要">30秒クイックスタート</a> ·
  <a href="#エンジニア向けアーキテクチャ安全性比較">エンジニア向け解説</a> ·
  <a href="#cli-リファレンス">CLI リファレンス</a> ·
  <a href="docs/INSTALL_FOR_AGENTS.md">Agent 向け導入ガイド</a> ·
  <a href="LICENSE">MIT ライセンス</a>
</p>

**Antigravity（Gemini）の背後に、見えない OpenAI Codex（GPT）の相棒を配置——ターミナルを切り替えることなく、より堅牢なコード生成・自動ダブルチェック・バグ詰まりからの脱出を実現します。**

仕組みはシンプルです。**あなたが会話する相手はこれまで通り Antigravity だけ。** アイデア整理や UI/デザインは Antigravity が担当し、重いバックエンド実装・リスクの高い変更のレビュー・2回連続で詰まったバグの原因調査だけ、裏側でローカルの **OpenAI Codex** に自動依頼して検証後にわかりやすく報告します。

- **非エンジニア・まずは成果を良くしたい方** → 下の [30秒クイックスタート](#30秒クイックスタートコード知識不要) で、1つの文章を Antigravity に貼るだけで導入完了です。
- **車輪の再発明を避けたいエンジニアの方** → [エンジニア向け：アーキテクチャ・安全性・比較](#エンジニア向けアーキテクチャ安全性比較) と [CLI リファレンス](#cli-リファレンス) をご覧ください。

> **[keli-wen/cospan](https://github.com/keli-wen/cospan)（MIT）をベースに構築。**
>
> Cospan の非同期オーケストレーション基盤とサイドバー UI に対する最小限の差分を維持しつつ、**Antigravity → Codex の単一窓口ワークフロー**に最適化しています。

---

## 30秒クイックスタート（コード知識不要）

### 事前に必要なもの（3つ）

1. **Antigravity（`agy`）** — デスクトップアプリ推奨（進捗サイドバーはデスクトップアプリ専用。CLI のみでも本体機能は利用可能）。
2. **OpenAI Codex CLI（`codex`）** — **ChatGPT Plus / Pro サブスクリプション**（`codex login`）または **OpenAI API キー / カスタムプロキシ** に対応。未導入の場合は `npm install -g @openai/codex`（macOS は `brew install --cask codex`）で導入するか、下のメッセージを貼れば不足項目を Antigravity が案内します。
3. **Node.js `>= 20.6` と `git`** — 外部 npm ランタイム依存はゼロです。

### ステップ1：このメッセージをそのまま Antigravity に貼り付けて送信

コマンドを覚える必要はありません。Antigravity が環境確認・安全なインストール・動作確認まで自動で行います：

```text
https://raw.githubusercontent.com/Alhabor/agy-codex/main/docs/INSTALL_FOR_AGENTS.md の生テキストを読み取り
（macOS/Linux は curl -fsSL、Windows PowerShell は curl.exe -fsSL を使用。raw.githubusercontent.com に到達できない場合は
git clone https://github.com/Alhabor/agy-codex.git を実行してローカルの docs/INSTALL_FOR_AGENTS.md を参照）、
手順に従って Antigravity 向けに agy-codex をインストール・検証し、日本語で結果を報告してください。
```

> [!NOTE]
> **この GitHub URL を Antigravity の標準プラグインインストーラーへ直接貼らないでください。** 上のプロンプト（または下記の手動インストール）を使うことで、Codex 専用スキル・自動協業ルール・サイドバー設定が正しく生成されます。

### ステップ2：Antigravity を再読み込みまたは再起動

一度再起動すると、自動協業ルールとデスクトップ版の **Cospan** 進捗サイドバーが有効になります。

### ステップ3：普段通りチャットするだけ（コマンド暗記不要）

いつも通り Antigravity に依頼するだけで、必要な場面では裏側で Codex が自動稼働します（デスクトップ版の **Cospan** パネルから進捗も確認できます）。

設定変更も自然な日本語で Antigravity に伝えるだけです：

- **「agy-codex を eco プロファイルに切り替えて」** — クォータ節約（ChatGPT Plus ユーザーにおすすめ）
- 「Codex の残り利用枠とリセット時刻、リセットクレジットの枚数を教えて」— `agy-codex quota` を実行
- **「直近7日間の agy-codex の利用統計を見せて」** — Codex の稼働回数やクォータ消費状況を確認
- **「agy-codex を更新して」** — `agy-codex upgrade` を実行し、保存済みの設定を引き継ぐ
- **「agy-codex をアンインストールして」** — いつでもきれいに削除

自動選択される GPT モデルと指定可能な推論レベルは、Codex のローカル `models_cache.json` に合わせて更新されるため、設定の手動変更は不要です。明示的に固定したモデルは引き続き使われます。

<details>
<summary><strong>ターミナルから手動インストールする場合（macOS / Linux / Windows、再実行で更新可能）</strong></summary>

**macOS / Linux (bash / zsh):**

```bash
REPO="$HOME/.agy-codex/repo"
if [ -d "$REPO/.git" ]; then git -C "$REPO" pull --ff-only; else git clone https://github.com/Alhabor/agy-codex.git "$REPO"; fi && \
  node "$REPO/bin/agy-codex.mjs" install
```

**Windows (PowerShell):**

```powershell
$Repo = "$HOME\.agy-codex\repo"
if (Test-Path "$Repo\.git") { git -C $Repo pull --ff-only } else { git clone https://github.com/Alhabor/agy-codex.git $Repo }
if ($LASTEXITCODE -eq 0) { node "$Repo\bin\agy-codex.mjs" install }
```

いつでも 0 トークンで診断：

```bash
# macOS / Linux（~/.local/bin が PATH にある場合）
agy-codex doctor --check --offline

# Windows (PowerShell) または PATH シム未設定時
node "$HOME/.agy-codex/repo/bin/agy-codex.mjs" doctor --check --offline
```

</details>

---

## 導入後に何が変わる？

| シーン                                         | 導入前（Antigravity 単体）   | 導入後（`agy-codex` 連携）                                                                    |
| ---------------------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------- |
| **ちょっとした修正・文章・UI/デザイン**        | 高速で美しい                 | 見た目は Antigravity が担当。Codex は外観を変えずに、範囲の明確な操作ロジックを実装できます。 |
| **複雑なバックエンド・CLI・テスト作成**        | 試行錯誤ループに時間がかかる | Antigravity が仕様を固めて Codex に実装を任せ、差分とテスト結果を確認します                   |
| **高リスクな設計・変更（DB・認証・並行処理）** | 単一モデルの盲点が残りやすい | Antigravity が自動で読み取り専用サンドボックスの Codex レビューを実施します                   |
| **同じバグで2回詰まったとき**                  | 同じ仮説でループしがち       | 2回失敗で自動ブレーキがかかり、Codex に別視点の原因調査を依頼します                           |
| **ファイルが衝突しない2つの作業**              | 1つずつ順番待ち              | Antigravity が UI を進めつつ、裏で Codex がバックエンドや監査を並列実行します                 |

<a id="3つのプロファイル再インストール不要で切替可能"></a>

### 5つのプロファイル（再インストール不要で切替可能）

| プロファイル        | おすすめ対象                                                                                                                                | 簡易質問 (`ask`)   | 読み取り専用監査 (`--readonly --restricted`)                 | 標準実装 / テスト                                      | 複雑な並行処理 / リファクタ               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------ | ------------------------------------------------------ | ----------------------------------------- |
| **`auto`** _(既定)_ | **お任せ自動配分**（余裕時は最新フラッグシップを推論レベル別に使用、逼迫時に `workhorse` へ自動切替。Plus ユーザーは初回に `eco` も選択可） | `flagship` / `low` | `flagship` / `high`（`tight` 時は `workhorse` / `medium`）   | 定型作業は AGY、難しいロジックは `flagship` / `medium` | `flagship` / `high`（余裕時 `max`）       |
| **`eco`**           | **ChatGPT Plus / 節約重視 / `astra` 非対応**                                                                                                | `sol` / `low`      | `sol` / `medium`（重要セキュリティ/データは `sol` / `high`） | `sol` / `low` または `medium`                          | `sol` / `high`                            |
| **`balanced`**      | **日常開発**（静的 Sol 中心のバランス型）                                                                                                   | `sol` / `low`      | `sol` / `high`（重要設計/並行処理は `astra` / `high`）       | `sol` / `medium`                                       | `sol` / `high`（または `astra` / `high`） |
| **`thorough`**      | **ChatGPT Pro / 高信頼プロジェクト**                                                                                                        | `sol` / `low`      | `astra` / `high`                                             | `astra` / `medium`                                     | `astra` / `high`                          |
| **`astra`**         | すべての委任に Astra を使用                                                                                                                 | `astra` / `low`    | `astra` / `high`                                             | 限定範囲 `medium` / 複数ファイル `high`                | `astra` / `max`                           |

`auto` はリスク、必要な判断の難しさ、作業の複雑さを重視し、ファイル数や行数に基準を設けません。見た目やレイアウト、文言、ドキュメント、2 分以内で済む軽微な修正、要件のすり合わせは AGY が担当します。機械的な変更や既存の手順で済む定型作業は、複数ファイルにまたがっていても AGY に任せます。難しいロジックを独立して実装できる場合や、原因不明の不具合を直す場合は、1 ファイルでも `flagship` / `medium`（`conserve` や `tight` では `workhorse`）に委任します。

作業の配分は `autopilot.balance` に従います。利用枠による一時停止が最優先です。停止の必要がなく `codex_only` の場合は、通常なら AGY が担当する作業も、委任可能なら Codex に任せます。独立したモジュールや別の作業ツリーで行う、見た目に関わらない大規模な定型作業は、`autopilot.offload_routine` が真の場合のみ委任します。

両者の週次枠について、期間の経過率から利用率を引いた値を比較します。5 時間枠が厳しい場合はそちらを優先し、両者とも余裕がなければ作業を止めてユーザーに確認します。`posture` と `recommended` は引き続き Codex のみを対象とします。

既定の **`auto`** は Codex の利用ペース（`surplus` / `balanced` / `conserve` / `tight` / `exhausted`）と `models_cache.json` の意味ロール（`flagship` / `workhorse` / `light`）からモデルを選び、新モデル系列や提供終了などの構造的変化時のみ一度だけ確認します（`agy-codex quota --ack <id>` で確認済み記録）。インストール時は `agy-codex install --profile astra`、導入後の切り替えには `agy-codex profile astra` を使います。別名 `astra` は `models_cache.json` に追従し、`--model-map astra=corp/astra` で固定できます。指定がなければ `astra` の `send` は `astra` / `high`、`ask` は `astra` / `low` です。キャッシュ上でモデルが対応していない推論レベルは、インストール時に利用可能なレベルへ調整されます。大規模な読み取り専用監査や複雑なアーキテクチャ設計で `ultra` を使うのは、ユーザーから明示的な依頼があった場合のみです。

### Codex の速度を 1 ターンだけ変更する

ユーザーから明示的な依頼があったターンだけ速度を指定します。Codex の `send`、`ask`、`continue`、`fork`、`restart` では `--service-tier fast|standard|inherit`（MCP では `service_tier`）を使えます。たとえば `cospan send --to codex --service-tier fast --prompt "…"` で高速モードをリクエストします。指定は次のターンに引き継がれず、モデルや推論レベル、保存済みの既定値も変わりません。

省略するか `inherit` を指定すると Codex 本来の設定が使われます。`--service-tier standard` は `service_tier="default"` を渡すため、Codex CLI が `"default"` に対応している必要があります。`fast` と `flex` のみを受け付ける旧版では、省略するか `inherit` を指定してください。高速モードの利用可否と使用量はモデルとプランによって異なります。

---

## エンジニア向け：アーキテクチャ・安全性・比較

フロンティアモデルは裸の API プロキシではなく、ネイティブハーネス（`Model × Harness`）内で最大の性能を発揮します。

| 方式                           |           非同期バックグラウンド            |      既定サンドボックス＋通知抑制      |   ルールによる自動起動    |      コスト / モデル制御       | セッション継続 (`continue`) |    パネル＋利用統計     |
| ------------------------------ | :-----------------------------------------: | :------------------------------------: | :-----------------------: | :----------------------------: | :-------------------------: | :---------------------: |
| シェルで裸の `codex exec`      |               手動スクリプト                |                  なし                  |           なし            |  高コスト既定を誤消費しやすい  |     `--last` 競合リスク     |          なし           |
| 同期 MCP ラッパー              |         長時間タスクでタイムアウト          |                実装依存                |           なし            |              手動              |        非対応が多い         |          なし           |
| 上流 `cospan`（5×5 汎用）      |              あり（最大120分）              |      任意（既定 `unrestricted`）       |   手動 `/cospan-codex`    |            毎回指定            |            あり             |     サイドバーのみ      |
| **`agy-codex`（AGY → Codex）** | **通常は最大120分、長時間探索は最大12時間** | **あり（`restricted` + `notify=[]`）** | **あり（5シグナル規約）** | **あり（4種＋`--model-map`）** | **あり（厳密な `job-id`）** | **サイドバー＋`stats`** |

### アーキテクチャ概要

```text
  ユーザー ──(自然な会話)──▶ Antigravity (Gemini)
                                │  要件・UI/UX・合格基準を整理
                                │  ユーザーと案を比較し、合意後に実装へ
                                │
                                │  rules/AGENTS.md の5シグナルで自動委譲
                                │  (非同期 cospan send / wait / continue / fork)
                                ▼
                       ローカル OpenAI Codex CLI
                                │  複雑な設計はまず Astra が読み取り専用で検討
                                │  サンドボックス: 監査 read-only / 実装 workspace-write
                                │  通知抑制: -c notify=[] (~/.codex/config.toml は無変更)
                                │  ローカルログ分離: ~/.cospan/trajectories/ (0700)
                                ▼
       Antigravity が差分、テスト、レンダリング結果を確認
                                │
                                ▼
         主な画像、設計上のトレードオフ、検証結果を提示
```

<a id="4シグナル自動トリガーと安全性保証"></a>

### 5シグナル自動トリガーと安全性保証

1. **高リスクの監査** — 永続化、並行処理、認証・権限、決済、外部 API、共通モジュールの設計や差分を `send --readonly --restricted` で監査します。
2. **検証可能な実装** — `auto` では前述のリスクと複雑さに応じて分担します。利用枠に余裕があるとき「複数ファイルまたは 40 行以上」を目安にするのは静的プロファイルのみです。委任時に対象ファイルと検証コマンドを示します。
3. **原因調査** — 同じ問題の修正に 2 回失敗したら、再現コマンドと失敗した 2 つの仮説を添えて、読み取り専用で調査を依頼します。
4. **並列実行** — `auto` では担当ファイルが重ならず、`autopilot.fanout` が許可する場合のみ並列実行します。
5. **実験による検証** — `send --readonly --restricted` でメモリ上の実験やファズテストをバックグラウンドで行い、再現可能な結果を報告します。`auto` では `flagship` / `high` を使います。

- **委任の上限** — 手戻りや相互レビューは 2 回までです。`auto` では書き込み可能な 1 回の作業で実装と自己検証を済ませます。通常の変更は読み取り専用監査を省略し、高リスクの変更もマージ前の監査は P0/P1 に絞って 1 回までとします。`--effort ultra` は自動で使わず、ユーザーが明示的に依頼した場合のみ指定します。AGY は委任前にソース全体を読み込まず、`--stat` と検証結果の要約で確認します。
- 長い報告書は、`--readonly --restricted` では要約に続けて全文を返します。Cospan がその応答を `<id>.result.md` に保存します。書き込み可能な場合は、指定の一時ファイルに全文を保存し、要約とファイルのパスだけを返します。
- **誠実な前提**：トリガー・プロファイル・2ラウンド上限は `rules/AGENTS.md` によるモデル誘導ルールであり、ハードな課金ストッパーではありません（従量課金 API 利用時はプロバイダ側の予算上限設定を推奨します）。
- **本番互換・共存ガード**：`defaults.codex.permissions: "restricted"` と `defaults.codex.effort` を設定（他の Cospan ハーネスへ影響なし）；監査は常に `--readonly --restricted`；ルール内に `node "<repo>/bin/cospan.mjs"` を埋め込むため `cospan` の PATH 設定不要；Windows は単一コマンド `--wait` と PowerShell 5.1 の UTF-16LE `--prompt-file` 自動デコードに対応；未管理の上流 Cospan プラグインと共有設定を保護；POSIX の軌跡ディレクトリを `0700` に制限（Issue 投稿時は機密パス・プロンプトをマスクしてください）。

---

## CLI リファレンス

_(Windows PowerShell や `~/.local/bin` が `PATH` に無い環境では、`agy-codex` の代わりに `node "$HOME/.agy-codex/repo/bin/agy-codex.mjs"` を実行してください。)_

| コマンド                                                             | 概要                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agy-codex install [flags]`                                          | スリム AGY プラグイン・ルール・Codex 専用サンドボックス/通知抑制・モデルマップ・POSIX シムを導入（`--profile`, `--model-map`, `--with-flow`, `--no-flow`, `--unrestricted`, `--restricted`, `--keep-notify`, `--silent-notify`, `--force`, `--no-bin-link`, `--bin-link`, `--json`）                                                                                          |
| `agy-codex profile [auto\|eco\|balanced\|thorough\|astra]`           | プロファイル確認・切替（管理下 `rules/AGENTS.md` と Codex の既定モデル・推論レベルを同期更新）                                                                                                                                                                                                                                                                                |
| `agy-codex doctor [--check] [--ping] [--quota] [--offline] [--json]` | Node、`codex` の互換性、プラグインとルールの準備状態、`models_cache.json`、`config.toml`（`model_provider` と `OPENAI_API_KEY` の有無）、競合ルーターを確認。プラグインの更新状況も表示。`--check` は互換性や準備状態に問題がある場合に非ゼロで終了し、`--offline` はネットワーク確認と ping を省略。 `--quota` で利用枠の概要を表示しても `--check` の結果には影響しません。 |
| `agy-codex quota [--offline] [--json] [--ack <id>]`                  | AGY と Codex の残り利用枠、リセット時刻、利用ペース、モデルの役割、推奨配分を表示します。オフライン時や Codex の取得失敗時はセッション記録を参照します。リセットクレジットはリアルタイム取得時のみ表示します。`--ack <id>` で通知を確認済みにします。                                                                                                                         |
| `agy-codex stats [--days N] [--workspace P]`                         | `~/.cospan/trajectories/` の保持済み Codex ジョブ（ワークスペースあたり最大50件）をオフライン 0 トークン集計                                                                                                                                                                                                                                                                  |
| `agy-codex upgrade`                                                  | 「agy-codex を更新して」と頼むと、変更のない Git 作業ツリーで `git pull --ff-only` を実行し、保存済みのプロファイルと設定で再インストールします。                                                                                                                                                                                                                             |
| `agy-codex uninstall [--purge-config]`                               | `agy-codex` 管理のプラグインとシムのみ安全に削除（上流インストール・共有設定・`trajectories/` を保護）                                                                                                                                                                                                                                                                        |

```text
agy-codex quota [--refresh] [--codex-only] [--agy-group gemini|3p] [--offline] [--json] [--ack <id>]
```

`quota` と `doctor --quota` は `agy usage --json` を使います。モデルのトークン消費はなく、コールドスタートには約 13 秒かかります。既定の双方向バランスはローカルの **Codex（ChatGPT サブスクリプション）** と Antigravity の **Gemini** 枠のみを比較します。`--agy-group 3p` は Antigravity 内部の Claude/3P 枠を読み取り専用で確認するためのオプション（ローカル Codex とは別枠）であり、`agy-codex` はローカルの `codex` CLI のみを起動し、ユーザーの明示的な指定なしに AGY 内部の Claude 枠を自動消費・切替することはありません。機密情報を除いたデータはローカルの `$COSPAN_HOME/agy-quota-cache.json` に 10 分間保存します。各枠のデータはその枠のリセット時に失効し、期限切れの週次データは比較に使いません。更新に失敗した場合やオフライン時でも、保存から 10 分以内で別の枠の `tight` または `exhausted` が有効なら、その側への割り当てを引き続き制限します。`--refresh` で再取得し、`--codex-only` で AGY を省略します。オフライン時とハートビート時は AGY のキャッシュのみを使います。AGY の情報が得られない場合は Codex の利用ペースだけで判断します。

ランタイムコマンド（`send`, `ask`, `wait`, `continue`, `fork`, `observe`, `result`, `cancel`, `restart`, `status`, `config`, `flow`）もそのまま利用可能です。`cospan-flow` ワークフローを使う場合は `--with-flow` を付けてインストールしてください。

**Codex ジョブと対話モードへの引き継ぎ**

- **設計の比較**。複雑なアーキテクチャ、並行処理、アルゴリズム、3D・物理シミュレーション、大規模なリファクタリングでは、AGY が設計を固める前に、Astra に `send --readonly --restricted --to codex --model astra` でコードを調べてもらい、設計案とトレードオフを比較します。`eco` では Sol を使います。ユーザーの合意後、`continue --id <job-id> --writable --restricted` で同じセッションから実装に移ります。`--writable` を省略すると読み取り専用のままです。
- **複数案の並列比較（Best-of-N）**。完了した同一の Codex レビューから、案ごとに `cospan fork --id <job-id> --writable --restricted --worktree --prompt "<設計案>"` を実行します。各スレッドは元の文脈を引き継ぎ、独立した ID を持ちます。キャッシュのヒット率は変動します。続きは各子ジョブの ID で指定し、`--last --to codex` は逐次実行時だけ使います。
- **変更の分離**。Git リポジトリ内で書き込み可能な `send`、`continue`、`fork` に `--worktree` を付けると、変更は Codex が管理する Git 作業ツリーに保存されます。そこで差分を確認し、テストを実行してください。`restart` は元のオプションを使い、分岐したジョブは同じ親セッションから再び分岐します。
- **参照画像**。`send`、`continue`、`fork`、`ask` では、元画像ごとに `--image <path>` を指定します。例は `--image front.png --image side.png` です。`continue` で添付するのは今回指定した画像のみです。`restart` は元のパスと権限を再利用します。
- **創作と探索**。新規の作業には `send --restricted --creative`（別名 `--goal-only`、`--raw` と併用不可）を使います。読み取り専用のレビューで提案した設計をユーザーが承認したら、`cospan fork --id <job-id> --writable --restricted --creative --prompt "<ユーザーの依頼文>"` でレビューから分岐し、実装やレンダリングを行います。ユーザーの依頼文を一字一句そのまま渡します。添えるのは元画像、指定された合格基準、客観的な環境情報だけです。設計やファイル構成は Astra に委ね、レンダリング、比較、修正を繰り返してもらいます。AGY は `read_file` などでレンダリング結果、スクリーンショット、図表、UI プレビュー、設計の比較資料を直接確認し、主要な画像と Astra が示したトレードオフをユーザーに見せます。
- **サンドボックス**。`--restricted` を維持します。Codex の `ask` は常に読み取り専用で、`--image` は使えますが、`--add-dir` と `--allow-network` は使えません。ワークスペース外への書き込みが許可された場合は、書き込み可能な `send` でディレクトリごとに `--add-dir <dir>` を指定します。後から追加するには新たに `send` を実行してください。通信が必要な場合のみ、書き込み可能な `send`、`continue` または `fork` に `--allow-network` を付けます。どちらの権限も `--readonly` とは併用できません。
- **Guardian の自動審査**。`approval_policy="never"` が Blender、GPU ツール、Playwright の利用を妨げる場合、書き込み可能な初回の Codex `send` に `--approve-for-me` を付けます。Guardian は `workspace-write` 内で申請を自動審査し、却下することもあります。既定値が無制限でも制限モードが適用され、`--readonly` や `--unrestricted` とは併用できません。`restart` のみがこの設定を引き継ぎます。
- **制限時間**。通常は既定 60m、最大 120m です。ユーザーが長時間の探索を明示的に求め、モデルが対応している場合に限り、毎回 `send`、`continue` または `fork` に `--effort persistent --timeout 4h` を指定します（既定 4h、最大 12h）。
- **引き継ぐ目安**。異なる環境や個人用ツールの連携、並列作業、相互に反証するレビュー、利用枠や統計の管理には Antigravity + Cospan を使います。単一のビジュアル・3D・ゲーム制作で実行中の方向修正、ネイティブの `computer_use` や GPU の GUI 操作が必要な場合や、数時間の `persistent` 実行には、AGY からネイティブの Codex App または `codex` TUI を勧めます。先にセッションで背景情報と素材を準備してから引き継ぐこともできます。
- **対話での引き継ぎ**。セッション ID が発行されたら、実行中でもサイドバーの「Copy codex resume」でコマンドをコピーできます。同時書き込みを避けるため、ジョブが終了または一時停止するまで待つか、`cospan cancel <job-id>` で取り消して停止を確認してから、ターミナルで `codex resume <id>` を実行してください。`cospan status <job-id> --json` と `observe` の `resume_command` でも同じコマンドを確認できます。

`agy-codex stats --days 7 --include-codex-sessions` は `$CODEX_HOME/sessions` も調べます。既定は `~/.codex/sessions` で、`--codex-sessions-dir <パス>` で変更できます。対応する Cospan スレッドがない `codex exec` は直接実行の可能性があります。ジョブ記録を削除した場合も該当します。サブエージェントは他のセッションに個別に計上します。続行したジョブはセッションの累積値と照合し、カウンターのリセット前の使用量も合算します。セッション記録がない場合、続行時に減少していないカウンターは累積値とみなします。対象期間は開始時刻で絞り込みます。`--json` の `codex_sessions` には、読み飛ばした圧縮ファイル数とスレッド ID のない使用量も表示されます。

`doctor` はモデルの提供終了、同じ階層の新モデル、サブエージェントのバージョンの遅れ、パッケージの更新、インストール済みプラグインのバージョンの不一致を知らせます。`--offline` でネットワーク確認を省略できます。固定していない別名は `models_cache.json` で利用可能な同系列の最新モデルに追従します。マッピングや既定値を `auto` にすると自動選択に戻ります。固定の指定がない旧バージョンのグローバル既定値は自動移行されます。旧モデルに固定するには `agy-codex install --model-map astra=<slug>` を実行してください。推論レベルもキャッシュに合わせて更新されます。通常の `send` では `--model astra --effort persistent` を使わないでください。

---

## よくある質問（FAQ）

- **ChatGPT Plus、OpenAI API キー、企業プロキシ（`model_provider`）でも使えますか？**
  はい。`astra` が無い Plus アカウントは `agy-codex profile eco` 推奨。API / カスタムモデル名は `agy-codex install --model-map sol=<高速モデル>,astra=<上位モデル>` で一括マッピングできます。
- **`~/.codex/config.toml` は書き換えられますか？**
  一切書き換えません。
- **すでに上流の `cospan` を Claude Code や DSH と併用している場合は？**
  `agy-codex install` は未管理の上流プラグインを検知して安全に停止します。Codex 専用構成へ切り替える場合のみ `--force` を指定するか、他スキルを維持したい場合は `node "<repo>/bin/cospan.mjs" install --host agy --restricted --with-agy-rule` を使用してください。

---

## クレジット・ライセンス

- Keli Wen 氏による **[keli-wen/cospan](https://github.com/keli-wen/cospan)**（MIT）をベースに構築されています。
- [MIT License](LICENSE) の下で公開されています。最小差分アーキテクチャと上流同期手順は [CUSTOMIZATIONS.md](CUSTOMIZATIONS.md) を参照してください。
