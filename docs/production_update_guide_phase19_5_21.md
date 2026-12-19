# 『Komame』本番環境アップデート手順書（Phase 19.5〜19.7・Phase 21 適用）

本ドキュメントは、稼働中の本番環境（Phase 18〜20 適用済みバージョン）に対し、**Phase 19.5〜19.7**（口座・ウォレット別出納［通帳ビュー］の口座専用モーダルダイアログ化・操作役割分離・ID列 `VARCHAR(64)` マイグレーション補強）および **Phase 21**（クレジットカード締め日・引き落とし日の `1〜31` 日自由入力対応・API バリデーション強化・一覧表記補正・全体レビューに伴うエッジケース改修）を安全に反映するための手順書です。

> [!NOTE]
> **Phase 19.5〜19.7・Phase 21 では新規テーブル・新規カラムの追加、NPM 依存パッケージの追加、および環境変数（`.env.production`）の変更はありません。**  
> ただし、Phase 19.5 で旧バージョンから運用中のテナントスキーマ向けに ID・外部キー列を `VARCHAR(36)` → `VARCHAR(64)` へ拡張するマイグレーション補強が `src/db/migrate.ts` に追加されているため、コンテナ差し替え後に冪等な `npm run db:migrate` の実行を推奨します。サービス停止時間は **数秒程度** です。

> [!WARNING]
> **現在稼働中の本番環境が Phase 17 以前（Phase 18〜20 未適用）の場合**  
> `git pull` で最新コードを取得すると Phase 18〜20 も同時に取り込まれます。特に **Phase 20 には過去日付の未精算クレジットカード明細を自動精算（口座残高減額）する機能**が含まれるため、Phase 18〜20 未適用の場合は必ず先に **[本番環境アップデート手順書（Phase 18〜20 適用）](production_update_guide_phase18_20.md)** の第2章 2.2（過去未精算クレカ明細の事前確認・整理）を実施してください。  
> また、Phase 11 以前（Phase 12〜15 未適用）の場合は **[本番環境アップデート手順書（Phase 12〜15 適用）](production_update_guide_phase12_15.md)** の事前確認（初期デモ管理者アカウントの本番遮断・DBマイグレーション）もあわせて確認してください。

---

## 目次

1. [適用対象の変更内容と影響範囲（Phase 19.5〜19.7・Phase 21）](#1-適用対象の変更内容と影響範囲phase-195197phase-21)
2. [アップデート前の事前確認](#2-アップデート前の事前確認)
3. [本番環境アップデート手順（ステップ・バイ・ステップ）](#3-本番環境アップデート手順ステップバイステップ)
4. [適用後の動作検証チェックリスト](#4-適用後の動作検証チェックリスト)
5. [トラブルシューティング](#5-トラブルシューティング)
6. [ロールバック（切り戻し）手順](#6-ロールバック切り戻し手順)

---

## 1. 適用対象の変更内容と影響範囲（Phase 19.5〜19.7・Phase 21）

### 1.1 更新概要一覧

| Phase | 主な機能・変更内容 | DB スキーマ変更 | 既存データ・本番運用への影響 |
| :--- | :--- | :---: | :--- |
| **Phase 19.5〜19.7**<br>（要件 12 / UI仕様 5.2） | **口座・ウォレット別出納（通帳ビュー）の専用モーダル化 & 操作役割分離**<br>・口座タブ（「登録決済手段 & 引き落とし資金フロー」下部）の旧インライン通帳セクション（`AccountLedgerSection.tsx`）を削除し、開いた口座専用のモーダルダイアログ（`AccountLedgerModal.tsx`）へ移行<br>・口座タブ「口座・ウォレット一覧」の**行全体クリック／タップで対象口座の通帳モーダルを起動**し、従来の口座編集モーダル（`EditAccountModal`）呼び出しを**各行右側の鉛筆ボタン**（イベント伝播停止）へ分離<br>・`Escape` キー／背景クリック／閉じるボタンでのクローズ、閉時状態初期化、再取得ループ防止（`onTriggerToastRef` / `useCallback`）を実装 | **軽微（列長補強）**<br>旧テナントスキーマの ID / FK 列 `VARCHAR(36)` → `VARCHAR(64)` 拡張（`migrate.ts`） | ・**UI 操作変更の周知推奨**: 口座編集は「行クリック」から「行右側の鉛筆ボタン」へ変更されます（バーチャル貯蓄・決済手段の編集操作は従来通り行・カードクリックのまま）。<br>・既存の口座残高・明細データへの変更はありません。<br>・`VARCHAR(64)` 拡張は上位互換のためデータ損失・ダウンタイムは発生しません。 |
| **Phase 21**<br>（要件 8, 10 / API 2.2, 2.3 / UI仕様 5.3） | **クレジットカード締め日・引き落とし日の自由入力対応 & 決済手段カード表記補正**<br>・`AddAccountModal.tsx` / `EditPaymentMethodModal.tsx` の締め日・引き落とし日プルダウン選択肢を統一（締め日: `月末 / 10日 / 15日 / 20日 / 自由入力`、引き落とし日: `27日 / 10日 / 26日 / 4日 / 月末 / 自由入力`）し、**「自由入力」選択時に `1〜31` の整数を入力できる共通コンポーネント（`CreditCardDayField.tsx`）**を導入<br>・`29〜31` 日指定時に 2 月等の小の月ではその月の末日へ丸めて引き落とし予定日を計算する挙動を統一<br>・`POST / PUT /api/accounts` で `closingDay` / `withdrawalDay`（`1〜31` または `99`:月末）および `withdrawalMonthOffset`（`0`:当月 / `1`:翌月 / `2`:翌々月）の厳格な整数・範囲バリデーションを追加（不正値は `400 Bad Request`）<br>・口座タブのクレジットカード一覧カード下部表記を補正し、`99` を「99日」ではなく「**月末**」と表示、さらに `withdrawalMonthOffset` に応じて「当月／翌月／翌々月」を正しく連動表示（日英両言語対応）<br>・全体レビュー改修: モーダルのタブ／種別切替時の残存エラークリア、およびクレジットカードの引き落とし日変更時に `GET /api/recurring-templates` の一覧 `dayOfMonth` も最新カード設定へ自動同期 | **なし**<br>（既存の `INT` 型カラムをそのまま使用） | ・既存のクレジットカード登録データはそのまま互換維持されます（プリセット外の日付が入っている場合は編集モーダル起動時に自動で「自由入力」モード表示）。<br>・既に `99`（月末）を設定していたカードは「99日」から「月末」へ正しく表示改善されます。<br>・万一既存データに範囲外の不正値（例: `0` や `32` 以上）が入っていた場合、今後の編集保存時に API バリデーション（`400`）で修正を求められます（第2章 2.2 で事前確認可能）。 |

### 1.2 前提条件・所要時間・停止時間

- **対象構成**: [environment_setup_guide.md](environment_setup_guide.md) に準拠した Docker Compose 本番環境（`docker-compose.prod.yml` / `.env.production`）
- **想定ディレクトリ**: `/opt/komame`（異なる場合はご自身の環境に合わせて読み替えてください）
- **DB マイグレーション (`npm run db:migrate`)**: **実行推奨**（旧テナントの `VARCHAR(36)` → `VARCHAR(64)` 拡張適用。冪等のため適用済み環境でも安全に数秒で完了）
- **NPM 依存パッケージ / `.env.production` の変更**: **なし**
- **所要時間目安**: 約 5〜10 分（うち Docker イメージビルド約 2〜5 分）
- **サービス停止時間目安**: **数秒程度**（稼働中に新イメージをビルドし、`up -d app` でコンテナを差し替えるのみ）

### 1.3 アップデート作業フロー

```mermaid
flowchart TD
    A["Step 0: コンテナ稼働確認 & 既存クレカ設定データの事前チェック"] --> B["Step 1: 現在のコミットハッシュ記録 & 作業ツリー確認"]
    B --> C["Step 2: データベースのバックアップ取得 (pg_dump)"]
    C --> D["Step 3: 最新コード取得 (git pull origin main)"]
    D --> E["Step 4: 稼働したまま新アプリイメージをビルド (docker compose build app)"]
    E --> F["Step 5: アプリコンテナ差し替え起動 (docker compose up -d app)"]
    F --> G["Step 6: DBマイグレーション実行 (npm run db:migrate / VARCHAR 64 補強)"]
    G --> H["Step 7: 起動ログ確認 & Phase 19.5〜19.7・Phase 21 動作検証実施"]
```

---

## 2. アップデート前の事前確認

### 2.1 コンテナ稼働状況の確認

本番サーバーへ SSH ログインし、プロジェクトディレクトリへ移動して稼働状況を確認します。

```bash
cd /opt/komame
docker compose --env-file .env.production -f docker-compose.prod.yml ps
```

- `komame-prod-postgres` が `Up (healthy)`、`komame-prod-app` が `Up` であることを確認します。

### 2.2 既存クレジットカードの締め日・引き落とし日設定の事前確認（任意推奨）

Phase 21 から `POST / PUT /api/accounts` のバリデーションが厳格化され、`closing_day` / `withdrawal_day` は `1〜31` または `99`（月末）、`withdrawal_month_offset` は `0 / 1 / 2` のみが許容されます。既存データに範囲外の値がないか確認しておくと安心です。

```bash
set -a
source .env.production
set +a

# 1. 稼働中の世帯スキーマ一覧を確認
docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" \
  -c "SELECT id, name, schema_name, status FROM public.households ORDER BY created_at;"
```

確認できた各 `<schema_name>`（例: `tenant_hh_xxxx`）について、クレジットカード設定一覧を確認します：

```bash
SCHEMA_NAME="tenant_hh_xxxx"  # ← 上記で確認したスキーマ名に置き換え

docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}" \
  -c "SELECT id, name, closing_day, withdrawal_day, withdrawal_month_offset, is_active
      FROM \"${SCHEMA_NAME}\".payment_methods
      WHERE type = 'credit_card'
      ORDER BY name;"
```

- `closing_day`・`withdrawal_day` が `NULL`、`1〜31`、または `99`、かつ `withdrawal_month_offset` が `0 / 1 / 2` であれば問題ありません。
- 万一範囲外の値が入っていた場合も既存参照は動作し、アップデート後に口座タブの決済手段編集モーダルから正しい日付へ修正して保存できます。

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
- `git status -s` で追跡対象ファイルの意図しないローカル変更がないことを確認します。

---

### Step 2: データベースのバックアップ取得（必須推奨）

マイグレーション（`VARCHAR(64)` 列長拡張）およびアプリ更新に備え、アップデート前に必ずバックアップを取得します。

```bash
mkdir -p /opt/komame/backups

set -a
source .env.production
set +a

BACKUP_FILE="/opt/komame/backups/pre_phase19_5_21_$(date +%Y%m%d_%H%M%S).sql.gz"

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
cd /opt/komame
git fetch origin
git pull origin main
git log -n 10 --oneline
```

Phase 19.5〜19.7・Phase 21 および全体レビューのコミットが含まれていることを確認します：
- `363a68c` `feat: 口座専用通帳ビューモーダル(Phase 19.5)の作成とマイグレーション・総合テスト修正`
- `f9563b4` `feat: 口座タブの操作役割分離・通帳ダイアログ起動切替および旧インラインセクション削除 (Phase 19.6)`
- `674a0b2` `test: 口座通帳モーダル構成向け単体テスト更新・総合テスト安定化・実画面検証を完了 (Phase 19.7)`
- `ef9bed1` 〜 `1523898`（Phase 21.1 〜 Phase 21.4: クレジットカード自由入力・バリデーション・UI・テスト）
- `852a5d0` `chore: 全体レビューによるエッジケース改修・通帳モーダル安定化およびPhase 21仕様書同期`

---

### Step 4: 新バージョンのアプリイメージを事前ビルド（無停止）

現在稼働中の `komame-prod-app` を止めずに、新しい Next.js Standalone 本番イメージをビルドします。

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml build app
```

- `Creating an optimized production build ...` → `Compiled successfully` → 全ルート（26ルート）のビルド完了を確認します。

---

### Step 5: アプリコンテナの差し替え起動

ビルド済みの新イメージを使って `app` コンテナのみを再作成・起動します（PostgreSQL コンテナは再起動せず稼働し続けます）。

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml up -d app
```

---

### Step 6: データベースマイグレーションの実行（`VARCHAR(64)` 拡張適用）

旧テナントスキーマに `VARCHAR(36)` 列が残っている場合に備え、マイグレーションを実行して全承認済み・停止中テナントスキーマのスキーマ整合性を最新化します。

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml exec app npm run db:migrate
```

- 出力の最後に `Database migration completed successfully!` と表示されることを確認します（既存テーブル・既存カラムに対する `already exists, skipping` の NOTICE 出力は正常動作です）。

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

### 4.1 Phase 19.5〜19.7: 口座専用通帳ビューモーダル & 操作役割分離
左サイドバー（またはボトムナビ）から **「口座・資金フロー」** タブを開いて確認します。

- [ ] **旧インライン通帳セクションの削除**:
  - 「登録決済手段 & 引き落とし資金フロー」の下部に常時表示されていたインラインの通帳セクションが表示されていないこと。
- [ ] **口座行クリック／タップで専用通帳モーダル起動**:
  - 「口座・ウォレット一覧」の任意の口座行をクリックすると、対象口座専用の「口座・ウォレット別出納（通帳ビュー）」モーダルダイアログが開き、ヘッダーに口座アイコン・口座名・口座種別が表示されること（別口座切替ドロップダウン／ピルがないこと）。
  - 月別切替（`< 前月` / `翌月 >` / `当月`）、並び順トグル（`昇順（通帳順）` ↔ `降順`）、および行クリックによるアコーディオン内訳展開がエラーなく動作すること。
  - `×` ボタン、背景オーバーレイクリック、および `Escape` キーでモーダルが閉じること。
- [ ] **鉛筆ボタンでの口座編集分離**:
  - 各口座行の右側にある鉛筆マークボタンをクリックすると、通帳モーダルではなく「口座・ウォレットの編集」モーダルのみが開くこと（※本番データに影響させない場合は「キャンセル」で閉じて確認完了）。

### 4.2 Phase 21: クレジットカード締め日・引き落とし日自由入力 & カード表記補正
同じく **「口座・資金フロー」** タブの「登録決済手段 & 引き落とし資金フロー」セクションで確認します。

- [ ] **決済手段カード下部の表記補正**:
  - 既存のクレジットカードカード下部で、`closingDay = 99` や `withdrawalDay = 99` が「99日」ではなく「**月末**」と表示されていること。
  - `withdrawalMonthOffset` に応じて「当月」「翌月」「翌々月」が正しく表示されていること（例: `締め日: 月末` / `引き落とし: 翌月27日`、`引き落とし: 翌月月末`）。
- [ ] **新規登録モーダルのハイブリッド自由入力 & バリデーション**:
  - 「＋決済手段追加」→ 種別「クレジットカード」を選択し、締め日・引き落とし日のプルダウンに「自由入力」があること、および 29〜31 日の小の月末日丸め注記が表示されること。
  - 「自由入力」を選択すると数値入力欄（`1〜31`）が表示され、`0` や `32` を入力して登録しようとするとエラーメッセージが表示されて保存が阻止されること。
  - 別のタブ（「銀行・ウォレット口座」）や別種別（「現金」等）へ切り替えた際、エラー表示がクリアされること（※確認後はキャンセルで閉じて完了）。
- [ ] **編集モーダルのプリセット統一 & 自由入力自動復元**:
  - 既存クレジットカードをクリックして「決済手段の編集」モーダルを開き、締め日・引き落とし日の選択肢が登録モーダルと統一されていること。
  - プリセット外の日付（例: `25日` や `31日`）を設定している場合は、編集モーダルを開いた時点で自動的に「自由入力」選択＋数値入力欄表示になること。
- [ ] **英語モード（任意確認）**:
  - サイドバーの言語切替を `English` にした際、クレジットカード一覧表記が `Closing Day: End of month` / `Withdrawal: Next month 27` のように日本語の「日」が混在せず表示されること。
- [ ] **定例支払いテンプレート連動（クレカ定例登録がある場合）**:
  - クレジットカードの引き落とし日を変更した場合、「記帳」タブ内の「定例支払いテンプレート管理」一覧の支払日表示も最新カードの引き落とし日に追従していること。

---

## 5. トラブルシューティング

| 症状 | 原因 | 対処方法 |
| :--- | :--- | :--- |
| **口座行をクリックしても従来の口座編集モーダルが開く／下部に古い通帳セクションが残っている** | 1. ブラウザや CDN（Cloudflare 等）が古い JS チャンクをキャッシュしている<br>2. `app` コンテナが最新イメージで再作成されていない | 1. ブラウザでスーパーリロード（`Ctrl + F5` / `Cmd + Shift + R`）を実行します。<br>2. サーバー側で `git log -n 3 --oneline` を確認し、`docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build --force-recreate app` を実行してください。 |
| **既存クレジットカードを編集保存しようとすると `400` バリデーションエラーになる** | 過去のバージョンで締め日・引き落とし日に範囲外値（例: `0` や `32` 以上）が保存されていた | 編集モーダルで締め日・引き落とし日を `1〜31` または「月末」、引き落とし月を「当月／翌月／翌々月」のいずれかへ修正してから「更新する」を押してください。 |
| **`npm run db:migrate` で接続エラーが出る** | `app` コンテナ起動直後で PostgreSQL 準備やネットワーク初期化が途中の可能性 | 数秒待ってから `docker compose --env-file .env.production -f docker-compose.prod.yml ps` で `postgres` が `healthy` であることを確認の上、再度 `docker compose --env-file .env.production -f docker-compose.prod.yml exec app npm run db:migrate` を実行してください。 |
| **`docker compose build app` 実行時にディスク容量不足エラーが出る** | 過去の古い Docker ビルドキャッシュや未使用イメージがストレージを圧迫している | `docker image prune -f` および `docker builder prune -f` で未使用イメージ・ビルドキャッシュを整理してから再ビルドしてください（※ `docker volume prune` は DB ボリューム保護のため絶対に実行しないでください）。 |

---

## 6. ロールバック（切り戻し）手順

### 6.1 アプリケーションのみを切り戻す場合（通常はこちらで十分）

Step 6 の `VARCHAR(64)` 拡張は旧バージョンとも完全互換があるため、Step 1 で控えたコミットハッシュ（`<PREVIOUS_COMMIT_HASH>`）へチェックアウトして `app` コンテナを再ビルド・起動するだけで切り戻せます。

> [!NOTE]
> Phase 21 で新しく `29〜31` 日を締め日・引き落とし日に登録したカードがある場合、旧バージョンへ戻すと小の月の締め日丸めや編集モーダル選択肢で差異が出るため、事前に `1〜28` 日または `99`（月末）へ戻しておくことを推奨します。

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

Step 2 で取得したバックアップファイル（`pre_phase19_5_21_YYYYMMDD_HHMMSS.sql.gz`）を使用してリストアします。

```bash
cd /opt/komame
set -a
source .env.production
set +a

# 1. アプリコンテナを停止
docker compose --env-file .env.production -f docker-compose.prod.yml stop app

# 2. バックアップから DB をリストア
gunzip -c /opt/komame/backups/pre_phase19_5_21_YYYYMMDD_HHMMSS.sql.gz | \
  docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  psql -p 5532 -U "${POSTGRES_USER:-komame_prod_user}" -d "${POSTGRES_DB:-komame_prod_db}"

# 3. 旧バージョンコードへ戻してアプリを再ビルド・起動
git checkout <PREVIOUS_COMMIT_HASH>
docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build app
```

> [!NOTE]
> ロールバック後、再び最新ブランチに戻る際は `git checkout main` を実行してください。
