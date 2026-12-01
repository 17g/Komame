# 『Komame』本番環境アップデート手順書（Phase 18〜20 適用）

本ドキュメントは、稼働中の本番環境（Phase 17 適用済みバージョン）に対し、**Phase 18**（クレジットカード月毎引き落とし予定額・累積残高ベース過不足チェック）、**Phase 19**（口座・ウォレット別出納［通帳ビュー］）、および **Phase 20**（クレジットカード引き落とし自動精算＆手動確定精算・24時間リバート整合性対応）を安全に反映するための手順書です。

> [!NOTE]
> **Phase 18〜20 ではデータベーススキーマ変更（`ALTER TABLE` 等）、NPM 依存パッケージの追加、および環境変数（`.env.production`）の変更はありません。**  
> 新イメージを事前ビルドした上で `app` コンテナを再起動するだけで反映が完了するため、サービス停止時間は **数秒程度** に抑えられます。

> [!IMPORTANT]
> **【必読】Phase 20 のクレジットカード自動精算に関する重要注意**  
> Phase 20 適用後は、ログイン直後のデータ同期（`GET /api/recurring-templates?autoSync=true`）において、**引き落とし予定日（`scheduled_withdrawal_date`）が当日以前（過去日付含む）のまま未精算（`is_settled = false`）で残っているクレジットカード支出明細が自動的に精算され、引き落とし元口座の残高から減額されます**。  
> これまでの運用で「すでに銀行口座から引き落とされた過去のクレカ明細が未精算のまま残っており、口座残高だけ手動で実残高に合わせていた」場合、アップデート直後の初回ログインで**口座残高が二重に減額される**可能性があります。  
> 必ず **第2章「2.2 過去日付の未精算クレジットカード明細の事前確認」** を実施し、必要に応じて事前整理またはアップデート後の対応を行ってください。

> [!WARNING]
> **現在稼働中の本番環境が Phase 11 以前（Phase 12〜15 未適用）の場合**  
> `git pull` で最新コードを取得すると Phase 12〜20 が一括で取り込まれます。Phase 12〜15 には **初期デモ管理者アカウント（`admin@komame.local` / `usr-yamada-taro-001`）の本番遮断** および **DB スキーママイグレーション** が含まれるため、Phase 12〜15 未適用の場合は必ず先に **[本番環境アップデート手順書（Phase 12〜15 適用）](production_update_guide_phase12_15.md)** の第2章（事前確認）およびマイグレーション手順を実施してください。

---

## 目次

1. [適用対象の変更内容と影響範囲（Phase 18〜20）](#1-適用対象の変更内容と影響範囲phase-1820)
2. [アップデート前の事前確認（重要）](#2-アップデート前の事前確認重要)
3. [本番環境アップデート手順（ステップ・バイ・ステップ）](#3-本番環境アップデート手順ステップバイステップ)
4. [適用後の動作検証チェックリスト](#4-適用後の動作検証チェックリスト)
5. [トラブルシューティング](#5-トラブルシューティング)
6. [ロールバック（切り戻し）手順](#6-ロールバック切り戻し手順)

---

## 1. 適用対象の変更内容と影響範囲（Phase 18〜20）

### 1.1 更新概要一覧

| Phase | 主な機能・変更内容 | DB スキーマ変更 | 既存データ・本番運用への影響 |
| :--- | :--- | :---: | :--- |
| **Phase 18**<br>（要件 9 / UI仕様 5） | **クレジットカード月毎引き落とし予定額・累積残高ベース過不足チェック**<br>・ダッシュボードのクレジットカード引き落とし予定カードに、全体未精算合計に加えて**月毎（`YYYY-MM`）の引き落とし予定日・件数・支払予定額・累積残高ベースの3段階シグナル（充足／注意／不足）**を一覧併記<br>・直近月から順に口座総残高・実質利用可能残高を差し引き、2ヶ月目以降の追加不足見込み額も正確に可視化 | **なし** | ・既存明細の読み取り集計ロジックの拡張のみのため、既存データへの副作用はありません。<br>・`scheduled_withdrawal_date` が未設定の古い明細もカードの締め日・引き落とし日・月オフセットから自動算出して表示します。 |
| **Phase 19**<br>（要件 12 / API 2.5 / UI仕様 5.2） | **口座・ウォレット別出納（通帳ビュー）機能**<br>・新設 API `GET /api/accounts/ledger` および口座タブ内「口座・ウォレット別出納」セクション（`AccountLedgerSection.tsx`）を追加<br>・選択口座に紐付く登録決済手段（クレカ・引落/デビット・QR・現金）および直接の収入・口座間振替・積立受入を串刺し抽出し、**決済手段・資金フローごとの1行合計＋アコーディオン内訳展開＋差引残高（現在残高起点逆算／予定見込み残高）**を通帳形式で表示<br>・月別切替、並び順トグル（通帳昇順／降順）、期間サマリーバーに対応 | **なし** | ・新規参照系 API および UI セクションの追加のみのため、既存の口座残高・明細データへの変更は発生しません。<br>・過去の論理削除済み決済手段に紐付く明細も履歴として維持表示されます。 |
| **Phase 20**<br>（要件 9 / API 3.6） | **クレジットカード引き落とし自動精算 & 手動確定精算機能**<br>・**自動精算**: 引き落とし予定日（`scheduled_withdrawal_date`）が到来した未精算クレカ支出明細（通常登録・定例支払い共通）を、ログイン後の自動同期（`/api/recurring-templates?autoSync=true`）時に自動で引き落とし元口座から減額し `is_settled = true` へ更新<br>・**手動確定精算**: 新設 API `POST /api/transactions/settle` およびダッシュボードの月毎「精算確定」ボタン／カード下部「引き落とし確定」ボタン＋確認モーダルを追加。「口座残高から減額して精算済みにする（推奨）」と「口座残高は変更せず精算済みにする」の2モードを選択可能<br>・**24時間リバート整合性**: `deductBalance: false`（残高変更なし精算）をリバートしても誤って口座残高が増額されないよう保護 | **なし** | ・**【重要】** 引き落とし予定日が当日以前の未精算クレカ明細（`is_settled = false`）が DB に残っている場合、初回ログイン時の自動同期で自動的に口座残高から減額されます（第2章 2.2 で事前確認必須）。<br>・自動精算・手動精算ともに監査ログと 24 時間チェックポイントが自動記録されるため、誤って精算された場合も管理タブの 24 時間リバートから取り消し可能です。 |

### 1.2 前提条件・所要時間・停止時間

- **対象構成**: [environment_setup_guide.md](environment_setup_guide.md) に準拠した Docker Compose 本番環境（`docker-compose.prod.yml` / `.env.production`）
- **想定ディレクトリ**: `/opt/komame`（異なる場合はご自身の環境に合わせて読み替えてください）
- **DB マイグレーション (`npm run db:migrate`)**: **不要**（※Phase 15 適用済みの場合。実行しても冪等のため無害です）
- **NPM 依存パッケージ / `.env.production` の変更**: **なし**
- **所要時間目安**: 約 5〜15 分（うち Docker イメージビルド約 2〜5 分、事前確認含む）
- **サービス停止時間目安**: **数秒程度**（稼働中に新イメージをビルドし、`up -d app` でコンテナを差し替えるのみ）

### 1.3 アップデート作業フロー

```mermaid
flowchart TD
    A["Step 0: コンテナ稼働確認 & 過去未精算クレカ明細の事前チェック"] --> B["Step 1: 現在のコミットハッシュ記録 & 作業ツリー確認"]
    B --> C["Step 2: データベースのバックアップ取得 (pg_dump)"]
    C --> D["Step 3: 必要に応じ過去未精算クレカ明細を事前整理 (該当世帯のみ)"]
    D --> E["Step 4: 最新コード取得 (git pull origin main)"]
    E --> F["Step 5: 稼働したまま新アプリイメージをビルド (docker compose build app)"]
    F --> G["Step 6: アプリコンテナの差し替え起動 (docker compose up -d app)"]
    G --> H["Step 7: 起動ログ確認 & Phase 18〜20 動作検証チェックリスト実施"]
```

---

## 2. アップデート前の事前確認（重要）

### 2.1 コンテナ稼働状況と Phase 15 適用済みの確認

本番サーバーへ SSH ログインし、プロジェクトディレクトリへ移動して稼働状況を確認します。

```bash
cd /opt/komame
docker compose --env-file .env.production -f docker-compose.prod.yml ps
```

- `komame-prod-postgres` が `Up (healthy)`、`komame-prod-app` が `Up` であることを確認します。
- Phase 15 以前からのアップデートかどうか不明な場合は、以下のコマンドで `recurring_templates` テーブルの存在を確認します：

```bash
set -a
source .env.production
set +a

docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" \
  -c "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema LIKE 'tenant_%' AND table_name = 'recurring_templates';"
```

- 既存のテナントスキーマに対して `recurring_templates` が表示されれば Phase 15 以降適用済みです。1件も表示されない場合は、先に [production_update_guide_phase12_15.md](production_update_guide_phase12_15.md) を参照してマイグレーションを実施してください。

### 2.2 過去日付の未精算クレジットカード明細の事前確認（Phase 20 重要チェック）

Phase 20 を適用すると、引き落とし予定日（`scheduled_withdrawal_date`）が **本日以前** の未精算クレジットカード支出明細が、初回ログイン時の自動同期で自動的に引き落とし元口座残高から減額されます。

以下のコマンドで、各世帯スキーマに「本日以前の引き落とし予定日のまま未精算（`is_settled = false`）になっているクレジットカード明細」が存在しないか事前に確認します。

```bash
set -a
source .env.production
set +a

# 1. 稼働中の世帯スキーマ一覧を確認
docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" \
  -c "SELECT id, name, schema_name, status FROM public.households ORDER BY created_at;"
```

確認できた各 `<schema_name>`（例: `tenant_hh_xxxx`）について、過去日付の未精算クレカ明細の件数・合計額を確認します：

```bash
SCHEMA_NAME="tenant_hh_xxxx"  # ← 上記で確認したスキーマ名に置き換え

docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" \
  -c "SELECT
        pm.name AS card_name,
        t.scheduled_withdrawal_date,
        COUNT(*) AS tx_count,
        SUM(t.amount) AS total_amount
      FROM \"${SCHEMA_NAME}\".transactions t
      JOIN \"${SCHEMA_NAME}\".payment_methods pm ON pm.id = t.payment_method_id
      WHERE t.type = 'expense'
        AND t.deleted_at IS NULL
        AND t.parent_transaction_id IS NULL
        AND t.is_settled = FALSE
        AND pm.type = 'credit_card'
        AND t.scheduled_withdrawal_date <= CURRENT_DATE
      GROUP BY pm.name, t.scheduled_withdrawal_date
      ORDER BY t.scheduled_withdrawal_date ASC;"
```

#### 確認結果に応じた対応方針

- **0 件だった場合**: そのまま第3章のアップデート手順へ進んで問題ありません。
- **1 件以上ヒットした場合**:
  - **ケース 1（本当に未引き落とし／まだ口座残高から引かれていない明細）**: そのままアップデートすれば、初回ログイン時に自動で口座残高から減額され精算済みになります（対応不要）。
  - **ケース 2（すでに銀行口座から引き落とし済みで、口座残高も実残高に手動調整済みの古い明細）**: 二重減額を防ぐため、**Step 2（バックアップ取得）完了後、Step 6（新アプリ起動）の前**に以下のいずれかで対処してください：
    - **推奨（事前 SQL で精算済み化・残高変更なし）**: 該当する過去日までの未精算クレカ明細を `is_settled = TRUE` に更新してから新バージョンを起動します（Step 3 に実行例を記載）。
    - **事後対応（UI リバート＋手動精算）**: そのまま起動して自動精算された場合は、管理タブの「24時間チェックポイントリバート」で `カード引落・定例支払い自動同期` を取り消した上で、ダッシュボードの「精算確定」ボタンから **「口座残高は変更せず精算済みにする」** を選択して確定してください。

---

## 3. 本番環境アップデート手順（ステップ・バイ・ステップ）

### Step 1: 現在のリビジョン記録と作業ツリー確認

切り戻し（ロールバック）時に使用できるよう、現在のコミットハッシュを控えます。

```bash
cd /opt/komame
git rev-parse HEAD
git status -s
```

- `git rev-parse HEAD` で出力されたコミットハッシュをメモします。
- `git status -s` で追跡対象ファイルの意図しない変更がないことを確認します。

---

### Step 2: データベースのバックアップ取得（必須推奨）

Phase 20 では初回ログイン時の自動精算で口座残高・明細ステータスが更新されるため、アップデート前に必ずバックアップを取得してください。

```bash
mkdir -p /opt/komame/backups

set -a
source .env.production
set +a

BACKUP_FILE="/opt/komame/backups/pre_phase18_20_$(date +%Y%m%d_%H%M%S).sql.gz"

docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  pg_dump -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" --clean --if-exists \
  | gzip > "${BACKUP_FILE}"

# バックアップファイルのサイズと整合性確認
ls -lh "${BACKUP_FILE}"
gzip -t "${BACKUP_FILE}" && echo "Backup integrity OK"
```

`Backup integrity OK` と表示されることを確認します。

---

### Step 3: （該当世帯のみ）すでに実口座から引き落とし済みの過去未精算クレカ明細の事前整理

> [!NOTE]
> 第2章 2.2 の確認で「0 件」または「未引き落としのため自動減額されてよい」場合は、この Step 3 をスキップして Step 4 へ進んでください。

すでに銀行口座から引き落とし済みで口座残高も手動調整済みの過去未精算クレカ明細が存在する場合は、指定日以前の明細を「残高変更なし」で精算済みに更新します：

```bash
SCHEMA_NAME="tenant_hh_xxxx"      # ← 対象世帯のスキーマ名
CUTOFF_DATE="2026-11-30"          # ← 精算済みにしたい引き落とし予定日の上限 (YYYY-MM-DD)

docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" \
  -c "UPDATE \"${SCHEMA_NAME}\".transactions t
      SET is_settled = TRUE, updated_at = NOW()
      FROM \"${SCHEMA_NAME}\".payment_methods pm
      WHERE t.payment_method_id = pm.id
        AND t.type = 'expense'
        AND t.deleted_at IS NULL
        AND t.parent_transaction_id IS NULL
        AND t.is_settled = FALSE
        AND pm.type = 'credit_card'
        AND t.scheduled_withdrawal_date <= '${CUTOFF_DATE}';"
```

---

### Step 4: 最新ソースコードの取得 (`git pull`)

```bash
cd /opt/komame
git fetch origin
git pull origin main
git log -n 10 --oneline
```

Phase 18〜20 および全体レビューのコミット（`feat: クレジットカード月毎引き落とし予定...`、`feat: クレジットカード引き落とし自動精算および手動確定精算機能を実装`、`feat: 口座タブに口座・ウォレット別出納（通帳ビュー）UIを実装`、`chore: 全体レビューによるクレカ精算・リバートエッジケース改修および仕様書最新化` 等）が取り込まれていることを確認します。

---

### Step 5: 新バージョンのアプリイメージを事前ビルド（無停止）

現在稼働中の `komame-prod-app` を止めずに、バックグラウンドで新しい Next.js Standalone 本番イメージをビルドします。

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml build app
```

- `Creating an optimized production build ...` → `Compiled successfully` → `/api/accounts/ledger` および `/api/transactions/settle` を含む全ルート（26ルート）のビルド完了を確認します。

---

### Step 6: アプリコンテナの差し替え起動

ビルド済みの新イメージを使って `app` コンテナのみを再作成・起動します（PostgreSQL コンテナは再起動せず稼働し続けます）。

```bash
# 1. 新イメージで app コンテナを差し替え起動
docker compose --env-file .env.production -f docker-compose.prod.yml up -d app

# 2.(任意・念のため) スキーママイグレーションの整合性確認を行いたい場合のみ実行
# docker compose --env-file .env.production -f docker-compose.prod.yml exec app npm run db:migrate
```

---

### Step 7: コンテナ稼働状態と起動ログの確認

```bash
# コンテナステータスの確認
docker compose --env-file .env.production -f docker-compose.prod.yml ps

# 直近の起動ログ確認
docker compose --env-file .env.production -f docker-compose.prod.yml logs --tail=50 app
```

確認ポイント：
- `komame-prod-app` の STATUS が `Up`、`komame-prod-postgres` が `Up (healthy)` であること。
- ログに `Ready in ...` が出力され、エラーログが出ていないこと。

---

## 4. 適用後の動作検証チェックリスト

PC ブラウザ（および必要に応じてスマートフォン）から本番 URL（`https://<あなたのドメイン>`）へアクセスし、以下の項目を確認します。

> [!TIP]
> ブラウザに古い CSS/JS キャッシュが残っている場合は、一度スーパーリロード（Windows: `Ctrl + F5` または `Ctrl + Shift + R` / Mac: `Cmd + Shift + R`）を実行してください。

### 4.1 Phase 18: クレジットカード月毎引き落とし予定一覧 & 累積残高過不足チェック
ダッシュボード上部の「クレジットカード引き落とし予定」カードで確認します。

- [ ] **月毎の引き落とし予定一覧の併記**:
  - 未精算明細があるクレジットカードを選択した際、従来の未精算合計額に加えて、中部に月毎（`YYYY年M月 (M/D引落)`）の予定行が直近月から昇順で表示されていること（直近月にはバッジ表示）。
- [ ] **累積残高ベースの3段階シグナル判定**:
  - 各月行に件数・支払予定額・過不足ステータス（充足／貯蓄枠から充当必要／不足額）が表示され、複数カード登録時はカード切替ピルに連動して切り替わること。

### 4.2 Phase 20: クレジットカード自動精算 & 手動確定精算
- [ ] **手動確定精算モーダルの表示確認**:
  - ダッシュボードの月毎予定行の「精算確定」ボタン、またはカード下部の「引き落とし確定」ボタンを押下すると確認モーダルが開き、対象カード・対象範囲・件数・合計額・引落元口座、および「口座残高から減額して精算済みにする（推奨）」「口座残高は変更せず精算済みにする」の2選択肢が表示されること（※本番データに影響させない場合は「キャンセル」で閉じて確認完了）。
- [ ] **初回同期時の自動精算結果の確認（該当明細があった場合）**:
  - 引き落とし予定日が当日以前の未精算クレカ明細があった場合、ログイン直後に自動精算が行われ、管理タブの監査ログに記録されていること。意図せず減額された場合は、管理タブの 24 時間チェックポイントリバートから安全に取り消せること。

### 4.3 Phase 19: 口座・ウォレット別出納（通帳ビュー）
左サイドバー（またはボトムナビ）から **「口座・資金フロー」** タブを開き、下部の「口座・ウォレット別出納（通帳ビュー）」セクションを確認します。

- [ ] **口座切替・月別切替・並び順トグル**:
  - 口座ピルで銀行口座・プリペイドウォレット・現金等を切り替えられ、`< 前月` / `翌月 >` / `当月` ボタンおよび並び順トグル（`昇順（通帳順）` ↔ `降順`）がエラーなく動作すること。
- [ ] **期間サマリーバーの表示**:
  - 「現在残高（ロックあり時は実質利用可能残高を併記）」「当月入金（実績）」「当月出金（実績）」「支払・引落予定（未精算）」が正しく表示されること。
- [ ] **1行合計表示 & アコーディオン内訳展開**:
  - 同一引き落とし日のクレジットカード明細や同日・同決済手段の明細が1行に集約され、入出金額と差引残高（予定行は予定残高）が表示されること。
  - 行をクリック／タップするとアコーディオンが開き、利用日・費目バッジ・店舗名（または相手先口座名）・簡易メモ・個別金額の内訳が確認できること。

---

## 5. トラブルシューティング

| 症状 | 原因 | 対処方法 |
| :--- | :--- | :--- |
| **アップデート直後のログインで、すでに引き落とし済みの過去クレカ分が口座残高から二重に減額された** | Phase 20 導入前から残っていた過去日付の未精算クレカ明細（`is_settled = false`）が自動精算された | 1. すぐに **管理タブ → 24時間チェックポイントリバート** を開き、`カード引落・定例支払い自動同期` のチェックポイントを実行して口座残高と未精算状態を元に戻します。<br>2. その後、ダッシュボードの該当月行の「精算確定」ボタンから **「口座残高は変更せず精算済みにする」** を選択して精算済みにしてください。 |
| **通帳ビューや月毎引き落とし予定が表示されない・ボタンが反応しない** | 1. ブラウザや CDN（Cloudflare 等）が古い JS/CSS チャンクをキャッシュしている<br>2. `app` コンテナが最新イメージで再作成されていない | 1. ブラウザでスーパーリロード（`Ctrl + F5` / `Cmd + Shift + R`）を実行します。<br>2. サーバー側で `git log -n 3 --oneline` を確認し、`docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build --force-recreate app` を実行してください。 |
| **`docker compose build app` 実行時にディスク容量不足エラーが出る** | 過去の古い Docker ビルドキャッシュや未使用イメージがストレージを圧迫している | `docker image prune -f` および `docker builder prune -f` で未使用のイメージ・ビルドキャッシュを整理してから再ビルドしてください（※ `docker volume prune` は DB ボリューム保護のため絶対に実行しないでください）。 |

---

## 6. ロールバック（切り戻し）手順

### 6.1 アプリケーションのみを切り戻す場合（自動精算による残高変動がない場合）

Phase 18〜20 では DB スキーマ変更がないため、Step 1 で控えたコミットハッシュ（`<PREVIOUS_COMMIT_HASH>`）へチェックアウトして `app` コンテナを再ビルド・起動するだけで切り戻せます。

```bash
cd /opt/komame

# 1. アップデート前のコミットへチェックアウト
git checkout <PREVIOUS_COMMIT_HASH>

# 2. 旧バージョンのアプリイメージをビルドして差し替え起動 (DBデータはそのまま維持)
docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build app

# 3. 稼働状態とログの確認
docker compose --env-file .env.production -f docker-compose.prod.yml ps
docker compose --env-file .env.production -f docker-compose.prod.yml logs --tail=50 app
```

### 6.2 データベースも含めて完全にアップデート前へ戻す場合

Step 2 で取得したバックアップファイル（`pre_phase18_20_YYYYMMDD_HHMMSS.sql.gz`）を使用してリストアします。

```bash
cd /opt/komame
set -a
source .env.production
set +a

# 1. アプリコンテナを停止
docker compose --env-file .env.production -f docker-compose.prod.yml stop app

# 2. バックアップから DB をリストア
gunzip -c /opt/komame/backups/pre_phase18_20_YYYYMMDD_HHMMSS.sql.gz | \
  docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}"

# 3. 旧バージョンコードへ戻してアプリを再ビルド・起動
git checkout <PREVIOUS_COMMIT_HASH>
docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build app
```

> [!NOTE]
> ロールバック後、再び最新ブランチに戻る際は `git checkout main` を実行してください。
