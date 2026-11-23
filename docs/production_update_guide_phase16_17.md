# 『Komame』本番環境アップデート手順書（Phase 16〜17 適用）

本ドキュメントは、稼働中の本番環境（Phase 15 適用済みバージョン）に対し、**Phase 16**（口座・決済手段種別の「引落・デビットカード」表示統一および既存互換正規化）および **Phase 17**（PC用サイドバーのビューポート高固定・上部独立スクロール・下部アクション常時表示）を安全に反映するための手順書です。

> [!NOTE]
> **Phase 16・17 は UI/UX およびフロントエンド表示ロジックの更新であり、データベーススキーマ変更（`ALTER TABLE` 等）や環境変数（`.env.production`）の変更はありません。**  
> 新イメージを事前ビルドした上で `app` コンテナを再起動するだけで反映が完了するため、サービス停止時間は **数秒程度** に抑えられます。

> [!WARNING]
> **現在稼働中の本番環境が Phase 11 以前（Phase 12〜15 未適用）の場合**  
> `git pull` で最新コードを取得すると Phase 12〜17 が一括で取り込まれます。Phase 12〜15 には **初期デモ管理者アカウント（`admin@komame.local` / `usr-yamada-taro-001`）の本番遮断** および **DB スキーママイグレーション** が含まれるため、Phase 12〜15 未適用の場合は必ず先に **[本番環境アップデート手順書（Phase 12〜15 適用）](production_update_guide_phase12_15.md)** の第2章（事前確認）およびマイグレーション手順を実施してください。

---

## 目次

1. [適用対象の変更内容と影響範囲（Phase 16〜17）](#1-適用対象の変更内容と影響範囲phase-1617)
2. [アップデート前の事前確認](#2-アップデート前の事前確認)
3. [本番環境アップデート手順（ステップ・バイ・ステップ）](#3-本番環境アップデート手順ステップバイステップ)
4. [適用後の動作検証チェックリスト](#4-適用後の動作検証チェックリスト)
5. [トラブルシューティング](#5-トラブルシューティング)
6. [ロールバック（切り戻し）手順](#6-ロールバック切り戻し手順)

---

## 1. 適用対象の変更内容と影響範囲（Phase 16〜17）

### 1.1 更新概要一覧

| Phase | 主な機能・変更内容 | DB スキーマ変更 | 既存データ・本番運用への影響 |
| :--- | :--- | :---: | :--- |
| **Phase 16**<br>（要件 8, 10, 11 / UI仕様 5.1） | **決済手段種別の表示名称変更（「デビットカード」→「引落・デビットカード」）および既存互換正規化**<br>・口座・資金フロー画面の種別バッジ、決済手段の追加モーダル（`AddAccountModal`）、編集モーダル（`EditPaymentMethodModal`）の種別表示を「**引落・デビットカード**」に統一<br>・過去データに `direct_debit` 種別が存在する場合も「引落・デビットカード」として統一表示し、編集時は `debit_card`（銀行口座のみ選択可）へ正規化 | **なし** | ・DB 内部値（`debit_card` / `direct_debit`）は変更されないため、既存の決済手段・過去明細・定例支払いテンプレートへの副作用はありません。<br>・通常明細登録時の即時残高減額および定例支払い時の指定日引き落とし挙動は従来通り維持されます。 |
| **Phase 17**<br>（要件 13 / UI仕様 2.4） | **PC用サイドバーのビューポート高固定・下部アクション常時表示対応**<br>・PC表示（画面幅 `1024px` 以上）の左サイドバー（`Sidebar.tsx`）をウィンドウ1画面分の高さ（`h-screen`）＋ `sticky top-0` に固定し、メイン画面が縦に長くてもサイドバーが引き伸ばされないよう改修<br>・ウィンドウ縦幅が狭いPC画面では上部メニュー領域（ロゴ・通知・ナビ・テーマ・言語）のみ独立して縦スクロール（`overflow-y-auto`）<br>・最下部フッター（ユーザー情報・`CSV` ダウンロードボタン・`ログアウト` ボタン）を常時サイドバー下端に固定表示（`shrink-0`） | **なし** | ・メイン画面（ダッシュボードや明細検索一覧など）を最下部までスクロールしなくても、常に画面左下の `CSV` 出力および `ログアウト` へ即座にアクセス可能になります。<br>・スマートフォン・タブレット表示（`1024px` 未満のヘッダー＆ボトムナビ）の挙動に変更はありません。 |

### 1.2 前提条件・所要時間・停止時間

- **対象構成**: [environment_setup_guide.md](environment_setup_guide.md) に準拠した Docker Compose 本番環境（`docker-compose.prod.yml` / `.env.production`）
- **想定ディレクトリ**: `/opt/komame`（異なる場合はご自身の環境に合わせて読み替えてください）
- **DB マイグレーション (`npm run db:migrate`)**: **不要**（※Phase 15 適用済みの場合。実行しても冪等のため無害です）
- **NPM 依存パッケージ / `.env.production` の変更**: **なし**
- **所要時間目安**: 約 5〜10 分（うち Docker イメージビルド約 2〜5 分）
- **サービス停止時間目安**: **数秒程度**（稼働中に新イメージをビルドし、`up -d app` でコンテナを差し替えるのみ）

### 1.3 アップデート作業フロー

```mermaid
flowchart TD
    A["Step 1: 現在のコミットハッシュ記録 & 状態確認"] --> B["Step 2: 念のためのDBバックアップ取得 (pg_dump)"]
    B --> C["Step 3: 最新コード取得 (git pull origin main)"]
    C --> D["Step 4: 稼働したまま新アプリイメージをビルド (docker compose build app)"]
    D --> E["Step 5: アプリコンテナの差し替え再起動 (docker compose up -d app)"]
    E --> F["Step 6: 起動ログ確認 & ブラウザ動作検証チェックリスト実施"]
```

---

## 2. アップデート前の事前確認

本番サーバーへ SSH ログインし、プロジェクトディレクトリへ移動して現在のコンテナ稼働状況を確認します。

```bash
cd /opt/komame
docker compose --env-file .env.production -f docker-compose.prod.yml ps
```

- `komame-prod-postgres` が `Up (healthy)`、`komame-prod-app` が `Up` であることを確認します。
- すでに Phase 15（定例支払いテンプレート管理機能）まで適用済みかどうか不明な場合は、以下のコマンドで `recurring_templates` テーブルの存在を確認できます：

```bash
set -a
source .env.production
set +a

docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" \
  -c "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema LIKE 'tenant_%' AND table_name = 'recurring_templates';"
```

- 既存のテナントスキーマに対して `recurring_templates` が表示されれば Phase 15 適用済みです（そのまま第3章へ進んでください）。
- 1件も表示されない場合は Phase 15 未適用のため、[production_update_guide_phase12_15.md](production_update_guide_phase12_15.md) の手順でマイグレーションを含めて適用してください。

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

### Step 2: データベースのバックアップ取得（推奨）

Phase 16・17 では DB を変更しませんが、本番メンテナンスのベストプラクティスとして直前のスナップショットを取得しておきます。

```bash
mkdir -p /opt/komame/backups

set -a
source .env.production
set +a

BACKUP_FILE="/opt/komame/backups/pre_phase16_17_$(date +%Y%m%d_%H%M%S).sql.gz"

docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  pg_dump -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" --clean --if-exists \
  | gzip > "${BACKUP_FILE}"

# バックアップファイルのサイズと整合性確認
ls -lh "${BACKUP_FILE}"
gzip -t "${BACKUP_FILE}" && echo "Backup integrity OK"
```

`Backup integrity OK` と表示されることを確認します。

---

### Step 3: 最新ソースコードの取得 (`git pull`)

```bash
git fetch origin
git pull origin main
git log -n 5 --oneline
```

Phase 16 および Phase 17 のコミット（`feat(accounts): 決済手段種別表示を「引落・デビットカード」へ統一...`、`feat(ui): PC用サイドバーのビューポート高固定・上部独立スクロール・下部アクション常時表示を実装` 等）が取り込まれていることを確認します。

---

### Step 4: 新バージョンのアプリイメージを事前ビルド（無停止）

現在稼働中の `komame-prod-app` を止めずに、バックグラウンドで新しい Next.js Standalone 本番イメージをビルドします。

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml build app
```

- `Creating an optimized production build ...` → `Compiled successfully` → イメージ出力までエラーなく完了することを確認します。

---

### Step 5: アプリコンテナの差し替え起動

ビルド済みの新イメージを使って `app` コンテナのみを再作成・起動します（PostgreSQL コンテナは再起動せずそのまま稼働し続けます）。

```bash
# 1. 新イメージで app コンテナを差し替え起動
docker compose --env-file .env.production -f docker-compose.prod.yml up -d app

# 2.(任意・念のため) スキーママイグレーションの整合性確認を行いたい場合のみ実行
# docker compose --env-file .env.production -f docker-compose.prod.yml exec app npm run db:migrate
```

---

### Step 6: コンテナ稼働状態と起動ログの確認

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

### 4.1 Phase 17: PC用サイドバーのビューポート高固定・下部アクション常時表示の確認
PC ブラウザ（ウィンドウ横幅 `1024px` 以上）でログインして確認します。

- [ ] **1画面高固定と下部ボタンの常時表示**:
  - ダッシュボードや明細検索など縦に長い画面を開いた状態で、**メイン画面を一度もスクロールしなくても**、左サイドバーの最下部に「ログイン中メールアドレス」「`CSV` ダウンロードボタン」「`ログアウト` ボタン」が表示されていること。
- [ ] **メイン画面スクロール時の固定追従 (`sticky top-0`)**:
  - 右側のメインコンテンツを上下にスクロールしても、左サイドバーが一緒に流れたり縦に引き伸ばされたりせず、常に画面左端に固定されていること。
- [ ] **ウィンドウ縦幅が狭い場合の内部独立スクロール**:
  - PC ブラウザのウィンドウの高さを意図的に低く（例: 縦 `500px` 程度に）縮めた際、最下部の「`CSV` / `ログアウト`」領域が下端に固定されたまま、上部のナビゲーション・テーマ切替・言語切替エリアだけをマウスホイールで独立して縦スクロールできること。

### 4.2 Phase 16: 決済手段種別「引落・デビットカード」表示統一の確認
左サイドバーから **「口座・資金フロー」** タブを開いて確認します。

- [ ] **決済手段一覧カードの種別バッジ**:
  - 既存のデビットカードまたは口座引落として登録されている決済手段カードの右上バッジが「**引落・デビットカード**」と表示されていること（「デビットカード」単独表記や「現金」への誤表示になっていないこと）。
- [ ] **新規追加モーダル (`AddAccountModal`) の種別選択肢**:
  - 「＋ 決済手段追加」（または「カード・決済手段」タブ）を開き、「種別」セレクトボックスの選択肢が以下の4種になっていること：
    1. `クレジットカード`
    2. `QR・バーコード決済`
    3. `引落・デビットカード`
    4. `現金`
  - 「引落・デビットカード」を選択した際、引き落とし元口座が「銀行口座のみ選択可」として制御されること。
- [ ] **決済手段編集モーダル (`EditPaymentMethodModal`) の種別選択肢**:
  - 既存の決済手段カードをクリックして編集モーダルを開いた際も、「種別」セレクトボックスに「**引落・デビットカード**」が表示され、正常にキャンセル・更新できること。

---

## 5. トラブルシューティング

| 症状 | 原因 | 対処方法 |
| :--- | :--- | :--- |
| **アップデート後もサイドバーが縦に伸びる、または表記が「デビットカード」のまま変わらない** | 1. ブラウザまたは Cloudflare 等の CDN キャッシュが古い JS/CSS チャンクを返している<br>2. `docker compose build app` 実行前に `git pull` が完了していなかった、または `up -d app` でコンテナが再作成されていない | 1. ブラウザでスーパーリロード（`Ctrl + F5` / `Cmd + Shift + R`）を実行します。<br>2. サーバー側で `git log -n 3 --oneline` を確認し、`docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build --force-recreate app` を実行してコンテナを強制再作成してください。 |
| **`docker compose build app` 実行時にディスク容量不足エラーが出る** | 過去の古い Docker ビルドキャッシュや未使用イメージがストレージを圧迫している | `docker image prune -f` および `docker builder prune -f` で未使用のイメージ・ビルドキャッシュを整理してから再ビルドしてください（※ `docker volume prune` は DB ボリューム保護のため実行しないでください）。 |

---

## 6. ロールバック（切り戻し）手順

万が一、アップデート前の状態へ戻す必要がある場合は、Phase 16・17 では DB スキーマ変更がないため、**ソースコードを Step 1 で控えたコミットハッシュ（`<PREVIOUS_COMMIT_HASH>`）に戻して `app` コンテナを再ビルド・起動するだけ**で即座に切り戻せます（その間に登録した明細データを失わずにロールバック可能です）。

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

> [!NOTE]
> データベース自体もアップデート前のバックアップ（`pre_phase16_17_YYYYMMDD_HHMMSS.sql.gz`）へ完全に戻したい場合のみ、以下のコマンドでリストアを実行してください：
> ```bash
> set -a && source .env.production && set +a
> docker compose --env-file .env.production -f docker-compose.prod.yml stop app
> gunzip -c /opt/komame/backups/pre_phase16_17_YYYYMMDD_HHMMSS.sql.gz | \
>   docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
>   psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}"
> docker compose --env-file .env.production -f docker-compose.prod.yml start app
> ```
> ロールバック後、再び最新ブランチに戻る際は `git checkout main` を実行してください。
