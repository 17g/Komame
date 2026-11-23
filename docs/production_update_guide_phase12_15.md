# 『Komame』本番環境アップデート手順書（Phase 12〜15 適用）

本ドキュメントは、稼働中の本番環境（Phase 11 以前のバージョン）に対し、**Phase 12〜15** および関連レビュー改修（新規世帯申請・承認制、初期デモ管理者アカウントの本番無効化、貯蓄目標の編集・アーカイブ/復元、定例支払いテンプレート＆自動予定明細追加）を安全に適用するための手順書です。

> [!CAUTION]
> **適用前に必ず「第2章：アップデート前の事前確認・移行準備」を実施してください。**  
> Phase 13 より、本番環境（`NODE_ENV=production`）では初期デモ管理者アカウント（メールアドレス `admin@komame.local` **またはユーザーID `usr-yamada-taro-001`**）のログインおよびセッション維持が完全に遮断されます。  
> 過去に `npm run db:seed` で本番初期アカウントを作成した場合、**メールアドレスを変更していてもユーザーIDが `usr-yamada-taro-001` のまま**になっている可能性があり、事前移行せずにアップデートすると管理者アカウントでログインできなくなります。

---

## 目次

1. [適用対象の変更内容と影響範囲（Phase 12〜15）](#1-適用対象の変更内容と影響範囲phase-1215)
2. [【最重要】アップデート前の事前確認・移行準備](#2-最重要アップデート前の事前確認移行準備)
3. [本番環境アップデート手順（ステップ・バイ・ステップ）](#3-本番環境アップデート手順ステップバイステップ)
4. [適用後の動作検証チェックリスト](#4-適用後の動作検証チェックリスト)
5. [トラブルシューティング](#5-トラブルシューティング)
6. [ロールバック（切り戻し）手順](#6-ロールバック切り戻し手順)

---

## 1. 適用対象の変更内容と影響範囲（Phase 12〜15）

### 1.1 更新概要一覧

| Phase | 主な機能・変更内容 | DB スキーマ変更（`npm run db:migrate` で自動適用） | 本番運用上の注意点 |
| :--- | :--- | :--- | :--- |
| **Phase 12** | 新規世帯登録の申請・許可制、システム管理者（Super Admin）による世帯承認・却下・再承認・停止・再開・申請抹消、未承認/却下/停止世帯のログイン・招待参加遮断 | `public.households` に `status`（既存世帯は自動で `'approved'`）、`reviewed_by`、`reviewed_at`、`rejection_reason` カラムを追加 | 既存世帯は自動で承認済みになりますが、**`is_super_admin = TRUE` のユーザーが最低1名存在すること**を確認してください |
| **Phase 13** | 初期デモ管理者アカウントのテスト環境（`NODE_ENV !== "production"`）限定化。本番でのログイン・セッション・招待参加・シード作成の拒否、ログイン画面デモ案内欄の非出力、`docker-compose.prod.yml` のデフォルトデモ資格情報フォールバック除去 | なし | **`admin@komame.local` または `usr-yamada-taro-001` を本番利用中の場合は事前移行が必須**（第2章参照） |
| **Phase 14** | 貯蓄目標の編集、未達成目標の削除、達成済み目標のアーカイブ/復元、進行中（未アーカイブ）目標のみを対象とした合算進捗・まめの樹・アドバイス集計 | 承認済み・停止中の全テナントスキーマ（`tenant_*`）の `savings_goals` に `is_archived` カラムを追加（既存レコードは `FALSE`） | 既存目標はすべて「進行中」として引き継がれます |
| **Phase 15** | 定例支払い（月次固定費・口座間振替）テンプレート管理、規定支払日翌日からの次回予定明細自動追加、支払日到来時の自動精算・手動精算、24時間リバート時の二重返戻防止・テンプレート履歴再同期 | 全承認済み・停止中テナントスキーマに `recurring_templates` テーブル作成、`transactions` に `recurring_template_id` カラム追加、関連インデックス 2 本追加 | ログイン時のデータ読込で自動同期 API（`/api/recurring-templates?autoSync=true`）が呼ばれます |

### 1.2 前提条件・所要時間・停止時間

- **対象構成**: [environment_setup_guide.md](environment_setup_guide.md) に準拠した Docker Compose 本番環境（`docker-compose.prod.yml` / `.env.production`）
- **想定ディレクトリ**: `/opt/komame`（異なる場合は環境に合わせて読み替えてください）
- **NPM 依存パッケージの変更**: なし（`package.json` / `Dockerfile` 変更なし）
- **所要時間目安**: 約 10〜15 分（うち Docker ビルド約 2〜5 分）
- **サービス停止時間目安**: 約 30 秒〜1 分（イメージ事前ビルド後に `app` コンテナのみ一時停止して DB マイグレーションを実施するため最小化されます）

### 1.3 アップデート作業フロー

```mermaid
flowchart TD
    A["事前確認 (DBユーザー/Super Admin/.env.production)"] --> B{"デモIDまたはデモEmailを使用中?"}
    B -- "はい" --> C["新管理者アカウント作成 & Super Admin昇格"]
    B -- "いいえ" --> D["バックアップ取得 (pg_dump)"]
    C --> D
    D --> E["最新コード取得 (git pull)"]
    E --> F["新イメージ事前ビルド (docker compose build app)"]
    F --> G["appコンテナ停止 & DBマイグレーション実行"]
    G --> H["新appコンテナ起動 & ログ/DB確認"]
    H --> I["本番動作検証チェックリスト実施"]
```

---

## 2. 【最重要】アップデート前の事前確認・移行準備

本番サーバーへ SSH ログインし、作業ディレクトリへ移動した上で `.env.production` の環境変数を現在のシェルへ読み込みます。

```bash
cd /opt/komame
set -a
source .env.production
set +a
```

### 2.1 現在のユーザー・世帯・Super Admin 権限の確認

稼働中の PostgreSQL コンテナに対して以下の SQL を実行し、現在のユーザー一覧と世帯一覧を確認します。

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" \
  -c "SELECT id, email, is_super_admin, is_active, created_at FROM public.users ORDER BY created_at;"
```

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" \
  -c "SELECT id, name, schema_name, created_at FROM public.households ORDER BY created_at;"
```

出力結果をもとに、以下の **チェック A** と **チェック B** を必ず確認してください。

---

### 2.2 【必須チェック A】デモ管理者 ID（`usr-yamada-taro-001`）または `admin@komame.local` の有無

`public.users` の一覧に、以下のいずれかに該当する**現在利用中の本番アカウント**が存在しないか確認します。

- `id` が **`usr-yamada-taro-001`** のユーザー
- `email` が **`admin@komame.local`** のユーザー

#### 該当するアカウントが存在しない場合
そのまま [2.3 【必須チェック B】](#23-必須チェック-bsuper-adminis_super_admin--trueの存在確認) へ進んでください。

#### 該当するアカウントを本番利用している場合（アップデート前に移行必須）
**旧バージョンが稼働している今のうちに**、以下の手順で新しい本番管理者アカウントへ移行します。

1. ブラウザで現在の本番 Komame にログインします。
2. **「管理・設定」** タブ → **「家族メンバー管理」** → **「＋ メンバーを招待」** を開きます。
3. 権限に **「管理者 (`admin`)」** を選択して招待リンクを発行します。
   - ※ 旧アカウントと同じメールアドレスを使いたい場合は、先に一時的な別メールアドレスで作成するか、後述の切り替え後にメールアドレスを調整してください（`admin@komame.local` は使用不可）。
4. ブラウザのシークレットウィンドウ等で発行した招待リンクを開き、**新しい本番用メールアドレスとパスワード**で登録を完了します（新しい `usr_...` 形式の ID が自動採番されます）。
5. 新しいアカウントでログインし、既存の口座・明細・管理タブが正常に閲覧できることを確認します。
6. DB で新しいユーザーにシステム管理者権限（`is_super_admin = TRUE`）を付与します（`<NEW_ADMIN_EMAIL>` は手順4のメールアドレスに置換）。

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" \
  -c "UPDATE public.users SET is_super_admin = TRUE WHERE email = '<NEW_ADMIN_EMAIL>';"
```

7. 再度ユーザー一覧を確認し、新アカウントの `id` が `usr-yamada-taro-001` 以外かつ `is_super_admin = t` になっていることを確認します。
   - ※ 旧デモアカウント（`usr-yamada-taro-001`）は過去の明細・監査ログとの紐付けを残すため**物理削除せず**、アップデート後の動作確認が完了したタイミングで無効化（`is_active = FALSE`）することを推奨します。

---

### 2.3 【必須チェック B】Super Admin（`is_super_admin = TRUE`）の存在確認

`public.users` の一覧で、`is_active = t` かつ **`is_super_admin = t`**（`usr-yamada-taro-001` / `admin@komame.local` 以外）のユーザーが最低 1 名存在するか確認します。

過去に Web 画面の「新規世帯を作成」から本番世帯を登録した場合、全ユーザーが `is_super_admin = f` のままになっていることがあります。該当する場合は、システム管理者とするアカウントへ事前に権限を付与してください。

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" \
  -c "UPDATE public.users SET is_super_admin = TRUE WHERE email = '<YOUR_ADMIN_EMAIL>';"
```

---

### 2.4 `.env.production` の設定確認

Phase 13 で `docker-compose.prod.yml` から初期デモ資格情報のデフォルトフォールバックが除去されました。`.env.production` の内容を確認します。

```bash
grep -E '^(POSTGRES_USER|POSTGRES_DB|PORT|LOG_LEVEL|DEFAULT_ADMIN_EMAIL|DEFAULT_HOUSEHOLD_NAME)=' .env.production
```

以下を満たしていることを確認してください。

- `POSTGRES_PASSWORD` が設定済みであること
- `JWT_SECRET` が 32 文字以上のランダム値（サンプル値以外）であること
- `DEFAULT_ADMIN_EMAIL` / `DEFAULT_ADMIN_PASSWORD` に `admin@komame.local` / `Password123!` が残っている場合は、本番用の値へ変更するか空にすること（※既存本番環境のアップデートでは `npm run db:seed` は実行しませんが、誤実行時の安全確保のため整理を推奨）

---

## 3. 本番環境アップデート手順（ステップ・バイ・ステップ）

家族メンバー等へ数十秒〜1分程度のメンテナンス停止を周知した上で実施してください。

### Step 1: 現在のリビジョン記録と作業ツリー確認

万が一のロールバックに備え、現在のコミットハッシュを控えます。

```bash
cd /opt/komame
git rev-parse HEAD
git status -s
```

- `git rev-parse HEAD` の出力（例: `db7249f...`）をメモしておきます。
- `git status -s` に予期しない変更ファイルがないことを確認します（`.env.production` や `backups/` は `.gitignore` 対象または未追跡であれば問題ありません）。

---

### Step 2: データベースのフルバックアップ取得（必須）

マイグレーション実行前に、全スキーマ（`public` および全 `tenant_*`）の完全バックアップを取得します。

```bash
mkdir -p /opt/komame/backups

set -a
source .env.production
set +a

BACKUP_FILE="/opt/komame/backups/pre_phase12_15_$(date +%Y%m%d_%H%M%S).sql.gz"

docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  pg_dump -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" --clean --if-exists \
  | gzip > "${BACKUP_FILE}"

# ファイルサイズ確認と gzip 整合性チェック
ls -lh "${BACKUP_FILE}"
gzip -t "${BACKUP_FILE}" && echo "Backup integrity OK"
```

`Backup integrity OK` が出力され、ファイルサイズが 0 バイトでないことを必ず確認してから次へ進みます。

---

### Step 3: 最新ソースコードの取得

```bash
git fetch origin
git pull origin main
git log -n 5 --oneline
```

Phase 15 完了コミット（例: `9580eb2` 以降）まで取得されていることを確認します。

---

### Step 4: 新バージョンのアプリイメージを事前ビルド（サービス稼働のまま実施）

旧コンテナを動かした状態で新イメージをビルドし、サービス停止時間を最小限に抑えます。

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml build app
```

エラーなくイメージビルドが完了することを確認します。

---

### Step 5: アプリコンテナ一時停止 & DB マイグレーション実行

新アプリが参照する新規カラム・新規テーブルを先に作成するため、`app` コンテナを停止してから新イメージで `npm run db:migrate` を実行します。

```bash
# 1. アプリコンテナのみ一時停止 (postgres は稼働継続)
docker compose --env-file .env.production -f docker-compose.prod.yml stop app

# 2. 新イメージを使用して DB マイグレーションを実行 (冪等・既存データ保持)
docker compose --env-file .env.production -f docker-compose.prod.yml run --rm app npm run db:migrate
```

ログの末尾に以下のメッセージが出力され、エラーなしで終了（Exit Code 0）することを確認します。

```text
INFO: ✅ Master schema tables verified.
INFO: 🔨 Setting up tenant schema: tenant_xxxx
INFO: ✅ Tenant schema tenant_xxxx ready.
INFO: 🎉 Database migration completed successfully!
```

> [!WARNING]
> **既存の本番環境では `npm run db:seed` を実行しないでください。**  
> 本番アップデートに必要な DB 変更は `npm run db:migrate` のみで完結します。

---

### Step 6: 新バージョンのアプリコンテナ起動 & 起動ログ確認

```bash
# 新イメージでアプリコンテナを起動
docker compose --env-file .env.production -f docker-compose.prod.yml up -d app

# コンテナ稼働状態の確認
docker compose --env-file .env.production -f docker-compose.prod.yml ps

# 起動ログの確認 (Ready 出力とエラー有無のチェック)
docker compose --env-file .env.production -f docker-compose.prod.yml logs --tail=50 app
```

確認ポイント：
- `komame-prod-postgres` が `Up (healthy)`、`komame-prod-app` が `Up` であること
- ログに `Ready in ...` が出力され、`【セキュリティ違反】` や致命的エラー（`"level":50`）が出ていないこと

---

### Step 7: DB マイグレーション反映結果の確認

Phase 12 / 14 / 15 のスキーマ変更が正しく反映されたことを SQL で確認します。

```bash
# 1. Phase 12: 既存世帯がすべて status = 'approved' になっていることを確認
docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" \
  -c "SELECT id, name, schema_name, status FROM public.households ORDER BY created_at;"

# 2. Phase 14 & 15: 全承認済みテナントに新規カラム・テーブルが存在することを確認
docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" \
  -c "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema LIKE 'tenant_%' AND table_name = 'recurring_templates' ORDER BY table_schema;"

docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" \
  -c "SELECT table_schema, table_name, column_name FROM information_schema.columns WHERE table_schema LIKE 'tenant_%' AND ((table_name = 'savings_goals' AND column_name = 'is_archived') OR (table_name = 'transactions' AND column_name = 'recurring_template_id')) ORDER BY table_schema, table_name;"
```

すべての既存承認済みテナントについて `recurring_templates`、`savings_goals.is_archived`、`transactions.recurring_template_id` が表示されれば DB 反映は正常です。

---

## 4. 適用後の動作検証チェックリスト

ブラウザから本番 URL（`https://<あなたのドメイン>`）へアクセスし、以下を順番に確認します。

### 基本疎通・既存データ保全
- [ ] HTTPS でログイン画面が正常に表示される
- [ ] 本番管理者アカウント（Super Admin）でログインできる
- [ ] 既存の口座残高・明細一覧・費目マスター・貯蓄目標が欠損なく表示される

### Phase 13（初期デモ管理者アカウントの本番無効化）
- [ ] ログアウト状態でログイン画面を表示した際、下部に **「初期デモ管理者アカウント（`admin@komame.local` / クイック入力）」欄が表示されない**
- [ ] メールアドレス入力欄のプレースホルダーが `user@example.com` になっている
- [ ] `admin@komame.local` / `Password123!` でログインを試行すると認証エラー（拒否）になる

### Phase 12（新規世帯申請・許可制 & Super Admin 管理）
- [ ] ログイン画面の「新規世帯登録」タブに、**システム管理者の承認後にログイン可能になる旨の案内**が表示されている
- [ ] Super Admin でログインし、**「管理・設定」** タブに **「システム管理：新規世帯登録の承認・アカウント管理」** セクションが表示される
- [ ] 世帯一覧に既存世帯が「承認済み」として表示されている
- [ ] （一般メンバーまたは非 Super Admin ユーザーがいる場合）そのユーザーではシステム管理セクションが表示されない

### Phase 14（貯蓄目標の編集・未達成削除・アーカイブ/復元）
- [ ] **「目標・成長」** タブを開き、既存の進行中目標が正常に表示される
- [ ] 目標カードに **「編集」** ボタンが表示され、モーダルが開閉できる
- [ ] 未達成目標には **「削除」** ボタン、達成済み目標（存在する場合）には **「アーカイブ」** ボタンが表示される

### Phase 15（定例支払いテンプレート管理 & 自動同期）
- [ ] **「記帳」** タブ内に **「定例支払いテンプレート管理」** セクションが表示される
- [ ] テンプレートの作成フォームで「支出」と「口座間振替」の切り替え、およびクレジットカード選択時の規定引き落とし日連動表示が機能する
- [ ] サーバーログに API エラーが出ていないことを確認する：

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml logs --since=15m app | grep '"level":50' || echo "No error logs found"
```

### 移行後の後片付け（チェック A で旧デモアカウントから移行した場合のみ）
新管理者アカウントでの動作確認が完了したら、不要になった旧デモアカウントを無効化しておきます（過去の明細・監査ログ参照を維持するため論理無効化のみ実施）。

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" \
  -c "UPDATE public.users SET is_active = FALSE WHERE id = 'usr-yamada-taro-001' OR email = 'admin@komame.local';"
```

---

## 5. トラブルシューティング

| 症状 | 原因 | 対処方法 |
| :--- | :--- | :--- |
| **アップデート直後から管理者アカウントでログインできなくなった** | 旧バージョンで `id = 'usr-yamada-taro-001'` または `email = 'admin@komame.local'` を本番アカウントとして使用しており、Phase 13 の本番ガードで遮断された | 1. 世帯内に他の管理者ユーザーがいる場合は、そのユーザーに DB から `is_super_admin = TRUE` を付与してログインし、新しい管理者アカウントを招待作成します。<br>2. 他にログイン可能なユーザーが一切いない場合は、第6章の手順で一時ロールバックし、第2章 2.2 の事前移行を実施してから再度アップデートしてください。 |
| **管理タブに「システム管理：新規世帯登録の承認・アカウント管理」が表示されない** | ログイン中ユーザーの `public.users.is_super_admin` が `FALSE` になっている | 第2章 2.3 の `UPDATE public.users SET is_super_admin = TRUE WHERE email = '...';` を実行し、ブラウザを再読み込みしてください（セッション検証時に DB からリアルタイム取得されるため即反映されます）。 |
| **`npm run db:migrate` で接続エラーになる** | `komame-prod-postgres` コンテナが停止または起動中、あるいは `.env.production` の読み込み漏れ | `docker compose --env-file .env.production -f docker-compose.prod.yml ps` で `postgres` が `healthy` であることを確認してから再実行してください。 |
| **`app` コンテナが起動直後に再起動を繰り返す** | `.env.production` の `JWT_SECRET` が未設定・32文字未満・既知サンプル値のいずれかに該当し、Fail-Fast 検証で停止している | `docker compose --env-file .env.production -f docker-compose.prod.yml logs --tail=50 app` でエラー詳細を確認し、`openssl rand -base64 48` で生成したキーを `.env.production` に設定して `up -d app` を実行してください。 |

---

## 6. ロールバック（切り戻し）手順

アップデート後に致命的な不具合が発生した場合は、Step 1 で控えたコミットハッシュ（`<PREVIOUS_COMMIT_HASH>`）と Step 2 で取得したバックアップファイル（`<BACKUP_FILE>`）を用いて直前の状態へ完全復元できます。

```bash
cd /opt/komame
set -a
source .env.production
set +a

# 1. アプリコンテナを停止
docker compose --env-file .env.production -f docker-compose.prod.yml stop app

# 2. 事前バックアップからデータベースを復元
gunzip -c /opt/komame/backups/pre_phase12_15_YYYYMMDD_HHMMSS.sql.gz | \
  docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}"

# 3. ソースコードをアップデート前のリビジョンへ戻す
git checkout <PREVIOUS_COMMIT_HASH>

# 4. 旧バージョンイメージを再ビルドして起動
docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build app

# 5. 稼働・ログ確認
docker compose --env-file .env.production -f docker-compose.prod.yml ps
docker compose --env-file .env.production -f docker-compose.prod.yml logs --tail=50 app
```

> [!NOTE]
> ロールバック完了後、再度アップデート作業を行う前に `git checkout main` でブランチへ戻すのを忘れないようにしてください。
