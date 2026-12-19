/**
 * 口座・ウォレット別出納（通帳ビュー）単体テスト (Phase 19.4 / 19.7)
 *
 * 実行方法: npx tsx scripts/test-account-ledger-unit.ts
 * 検証対象:
 *   1. 日付・年月バリデーション & JST年月シフトヘルパー
 *   2. 登録決済手段の串刺し抽出 & 二重計上防止:
 *      - クレジットカード / 引落・デビットカード / QRコード / 現金フォールバック
 *      - 収入 / 口座間振替（出金・入金）/ 積立投資受入（親取引参照での相手先口座解決）
 *      - 論理削除済み明細 (deletedAt != null) および自己振替の除外
 *      - 論理削除済み決済手段 (isActive: false) を用いた過去明細の紐付け維持
 *   3. 基準日付解決 & 1行合計グルーピング:
 *      - クレカ支出: scheduledWithdrawalDate 基準（未設定時は締め日・引き落とし日・月オフセットから算出）
 *      - 未精算定例支払い予定: scheduledWithdrawalDate 基準
 *      - 即時決済・収入・振替: date 基準、同日×決済手段・フロー種別×精算状態で1行集約
 *   4. 現在残高起点の確定差引残高逆算 & 予定見込み残高順次加算
 *   5. 月別フィルタリング & 期間サマリー集計 (settledIn/Out, scheduledIn/Out, netSettled, projectedEndBalance)
 *   6. API / UI 統合の静的コード検査
 */

import fs from "fs";
import path from "path";
import {
  buildAccountLedger,
  isValidYearMonth,
  resolveDefaultFallbackAccounts,
  resolveExpenseSourceAccountId,
  resolveTransactionEffectiveDate,
  shiftYearMonth,
  type LedgerAccountInput,
  type LedgerCategoryInput,
  type LedgerPaymentMethodInput,
  type LedgerTransactionInput,
} from "../src/lib/account-ledger-helpers";

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ [ASSERTION FAILED]: ${message}`);
    throw new Error(message);
  }
  console.log(`✅ [PASS]: ${message}`);
}

console.log("=================================================");
console.log("📒 Komame Account Ledger (Passbook View) Unit Tests");
console.log("=================================================\n");

// =========================================================
// 1. 年月バリデーション & シフトヘルパー
// =========================================================
console.log("--- 1. Year-Month Validation & Shift Helpers ---");

assert(isValidYearMonth("2026-01") && isValidYearMonth("2026-12"), "有効な YYYY-MM が true を返す");
assert(
  !isValidYearMonth("2026-00") &&
    !isValidYearMonth("2026-13") &&
    !isValidYearMonth("2026/12") &&
    !isValidYearMonth("26-12"),
  "不正な年月フォーマットが false を返す"
);
assert(shiftYearMonth("2026-01", -1) === "2025-12", "2026-01 の前月シフトが 2025-12 になる");
assert(shiftYearMonth("2026-12", 1) === "2027-01", "2026-12 の翌月シフトが 2027-01 になる");

// =========================================================
// 2. 串刺し抽出・フォールバック・二重計上防止・1行集約・残高逆算
// =========================================================
console.log("\n--- 2. Cross-Payment Extraction, Grouping & Backward/Projected Balance ---");

const accounts: LedgerAccountInput[] = [
  {
    id: "acc_bank",
    name: "メイン銀行",
    type: "bank",
    balance: 200_000,
    sortOrder: 1,
    isActive: true,
    reservedAmount: 50_000,
    availableBalance: 150_000,
  },
  {
    id: "acc_cash",
    name: "現金財布",
    type: "cash",
    balance: 25_000,
    sortOrder: 2,
    isActive: true,
    reservedAmount: 0,
    availableBalance: 25_000,
  },
  {
    id: "acc_wallet",
    name: "PayPayウォレット",
    type: "prepaid_wallet",
    balance: 12_000,
    sortOrder: 3,
    isActive: true,
    reservedAmount: 0,
    availableBalance: 12_000,
  },
  {
    id: "acc_nisa",
    name: "つみたてNISA",
    type: "nisa_investment",
    balance: 300_000,
    sortOrder: 4,
    isActive: true,
    reservedAmount: 0,
    availableBalance: 300_000,
  },
];

const paymentMethods: LedgerPaymentMethodInput[] = [
  {
    id: "pm_card_rakuten",
    name: "楽天カード",
    type: "credit_card",
    sourceAccountId: "acc_bank",
    closingDay: 99,
    withdrawalDay: 27,
    withdrawalMonthOffset: 1,
    isActive: true,
  },
  {
    id: "pm_debit_bank",
    name: "銀行デビット",
    type: "debit_card",
    sourceAccountId: "acc_bank",
    isActive: true,
  },
  {
    id: "pm_old_direct",
    name: "解約済み引き落とし",
    type: "direct_debit",
    sourceAccountId: "acc_bank",
    isActive: false, // 論理削除済みでも過去履歴は維持
  },
  {
    id: "pm_cash",
    name: "現金払い",
    type: "cash",
    sourceAccountId: null, // デフォルト現金口座フォールバック
    isActive: true,
  },
  {
    id: "pm_qr",
    name: "PayPay残高払い",
    type: "qr_code",
    sourceAccountId: null, // デフォルトウォレットフォールバック
    isActive: true,
  },
];

const categories: LedgerCategoryInput[] = [
  { id: "cat_food", name: "食費", icon: "🥦", color: "#2E7D32" },
  { id: "cat_util", name: "水道光熱費", icon: "💡", color: "#EAB308" },
  { id: "cat_inv", name: "貯蓄・投資", icon: "📈", color: "#2563EB" },
];

// フォールバック解決検証
const fallbacks = resolveDefaultFallbackAccounts(accounts);
assert(
  fallbacks.defaultCashAccountId === "acc_cash" &&
    fallbacks.defaultWalletAccountId === "acc_wallet",
  "現金・QRデフォルトフォールバック口座が正しく解決される"
);
assert(
  resolveExpenseSourceAccountId({
    paymentMethod: paymentMethods[3],
    fromAccountId: null,
    ...fallbacks,
  }) === "acc_cash",
  "sourceAccountId 未設定の現金決済が現金口座へフォールバックされる"
);
assert(
  resolveExpenseSourceAccountId({
    paymentMethod: paymentMethods[4],
    fromAccountId: null,
    ...fallbacks,
  }) === "acc_wallet",
  "sourceAccountId 未設定のQR決済がプリペイドウォレット口座へフォールバックされる"
);

// クレカ基準日解決検証（scheduledWithdrawalDate 未設定時は締め日等から算出）
assert(
  resolveTransactionEffectiveDate(
    { type: "expense", date: "2026-10-15", isSettled: false, scheduledWithdrawalDate: null },
    { type: "credit_card", closingDay: 15, withdrawalDay: 10, withdrawalMonthOffset: 1 }
  ) === "2026-11-10",
  "クレカ未設定 scheduledWithdrawalDate が締め日基準で 2026-11-10 に算出される"
);

// acc_bank に対する全期間取引シナリオ:
// 現在残高 = 200,000円 (2026-11月の実績取引反映後、2026-12月にも1件精算済みがあると想定)
// - 2026-11-05 (settled): 給与収入 +250,000 (acc_bank)
// - 2026-11-10 (settled): 銀行デビット 2件 (3,000 + 2,000 = 5,000) -> 1行集約
// - 2026-11-12 (settled): 解約済み引き落とし 4,000 (isActive=false 決済手段でも表示維持)
// - 2026-11-20 (settled): 積立NISA支出 20,000 (pm_debit_bank -> acc_nisa) + 連動受入振替 (acc_nisa 側へ)
//   ※ acc_bank 側では pm_debit_bank の出金 20,000 として1回のみ計上される（二重計上防止）
// - 2026-11-25 (settled): 口座間振替出金 10,000 (acc_bank -> acc_cash)
// - 2026-11-27 (scheduled): 楽天カード引き落とし予定 2件 (10月利用: 18,000 + 12,000 = 30,000) -> 1行集約
// - 2026-11-28 (scheduled): 定例直接引き落とし予定 8,000
// - 2026-12-01 (settled): 翌月12月の実績支出 15,000 (銀行デビット) -> 逆算で11月期末残高が 215,000 になるはず！
// - 論理削除済み明細 (999,999円) & 自己振替 (acc_bank -> acc_bank, 50,000円) は除外
// - 現金払い / QR払い明細は acc_bank には混入しない
const transactions: LedgerTransactionInput[] = [
  {
    id: "tx_nov_income",
    type: "income",
    date: "2026-11-05",
    amount: 250_000,
    toAccountId: "acc_bank",
    shopName: "株式会社サンプル給与",
    isSettled: true,
    createdAt: "2026-11-05T09:00:00Z",
  },
  {
    id: "tx_nov_debit_1",
    type: "expense",
    date: "2026-11-10",
    amount: 3_000,
    categoryId: "cat_food",
    paymentMethodId: "pm_debit_bank",
    shopName: "スーパーA",
    note: "食材",
    isSettled: true,
    createdAt: "2026-11-10T11:00:00Z",
  },
  {
    id: "tx_nov_debit_2",
    type: "expense",
    date: "2026-11-10",
    amount: 2_000,
    categoryId: "cat_food",
    paymentMethodId: "pm_debit_bank",
    shopName: "ドラッグストアB",
    isSettled: true,
    createdAt: "2026-11-10T14:00:00Z",
  },
  {
    id: "tx_nov_old_pm",
    type: "expense",
    date: "2026-11-12",
    amount: 4_000,
    categoryId: "cat_util",
    paymentMethodId: "pm_old_direct",
    shopName: "旧ガス会社",
    isSettled: true,
    createdAt: "2026-11-12T10:00:00Z",
  },
  {
    id: "tx_nov_nisa_parent",
    type: "expense",
    date: "2026-11-20",
    amount: 20_000,
    categoryId: "cat_inv",
    paymentMethodId: "pm_debit_bank",
    toAccountId: "acc_nisa",
    shopName: "SBI証券NISA",
    isSettled: true,
    createdAt: "2026-11-20T09:00:00Z",
  },
  {
    id: "tx_nov_nisa_child",
    type: "transfer",
    date: "2026-11-20",
    amount: 20_000,
    fromAccountId: null,
    toAccountId: "acc_nisa",
    parentTransactionId: "tx_nov_nisa_parent",
    shopName: "SBI証券NISA（受入）",
    isSettled: true,
    createdAt: "2026-11-20T09:00:01Z",
  },
  {
    id: "tx_nov_transfer_cash",
    type: "transfer",
    date: "2026-11-25",
    amount: 10_000,
    fromAccountId: "acc_bank",
    toAccountId: "acc_cash",
    shopName: "ATM出金",
    isSettled: true,
    createdAt: "2026-11-25T12:00:00Z",
  },
  {
    id: "tx_card_1",
    type: "expense",
    date: "2026-10-12",
    amount: 18_000,
    categoryId: "cat_food",
    paymentMethodId: "pm_card_rakuten",
    shopName: "百貨店X",
    isSettled: false,
    scheduledWithdrawalDate: "2026-11-27",
    createdAt: "2026-10-12T15:00:00Z",
  },
  {
    id: "tx_card_2",
    type: "expense",
    date: "2026-10-22",
    amount: 12_000,
    categoryId: "cat_util",
    paymentMethodId: "pm_card_rakuten",
    shopName: "電力会社Y",
    isSettled: false,
    // scheduledWithdrawalDate 省略 -> closingDay=99, withdrawalDay=27, offset=1 から 2026-11-27 算出
    scheduledWithdrawalDate: null,
    createdAt: "2026-10-22T15:00:00Z",
  },
  {
    id: "tx_nov_recurring_direct",
    type: "expense",
    date: "2026-11-01",
    amount: 8_000,
    categoryId: "cat_util",
    fromAccountId: "acc_bank",
    shopName: "水道局（定例予定）",
    isSettled: false,
    scheduledWithdrawalDate: "2026-11-28",
    createdAt: "2026-11-01T00:00:00Z",
  },
  {
    id: "tx_dec_settled_debit",
    type: "expense",
    date: "2026-12-01",
    amount: 15_000,
    categoryId: "cat_food",
    paymentMethodId: "pm_debit_bank",
    shopName: "12月スーパー",
    isSettled: true,
    createdAt: "2026-12-01T10:00:00Z",
  },
  // 除外対象群
  {
    id: "tx_deleted",
    type: "expense",
    date: "2026-11-15",
    amount: 999_999,
    paymentMethodId: "pm_debit_bank",
    shopName: "削除済み明細",
    isSettled: true,
    deletedAt: "2026-11-16T00:00:00Z",
  },
  {
    id: "tx_self_transfer",
    type: "transfer",
    date: "2026-11-16",
    amount: 50_000,
    fromAccountId: "acc_bank",
    toAccountId: "acc_bank",
    shopName: "自己振替",
    isSettled: true,
  },
  {
    id: "tx_cash_only",
    type: "expense",
    date: "2026-11-18",
    amount: 1_500,
    paymentMethodId: "pm_cash",
    shopName: "パン屋（現金）",
    isSettled: true,
  },
  {
    id: "tx_qr_only",
    type: "expense",
    date: "2026-11-19",
    amount: 900,
    paymentMethodId: "pm_qr",
    shopName: "自販機（QR）",
    isSettled: true,
  },
];

const bankNovLedger = buildAccountLedger({
  targetAccount: accounts[0],
  month: "2026-11",
  accounts,
  paymentMethods,
  categories,
  transactions,
});

assert(
  bankNovLedger.account.balance === 200_000 &&
    bankNovLedger.account.reservedAmount === 50_000 &&
    bankNovLedger.account.availableBalance === 150_000,
  "対象口座情報・貯蓄ロック額・利用可能残高が正しく返却される"
);

// 2026-11 の行数は 7行:
// 1. 11-05 income (+250,000)
// 2. 11-10 debit_card (5,000 / 2件)
// 3. 11-12 direct_debit (4,000 / 解約済み決済手段維持)
// 4. 11-20 debit_card (20,000 / NISA支出1回のみ)
// 5. 11-25 transfer_out (10,000 / ATM出金)
// 6. 11-27 credit_card scheduled (30,000 / 2件)
// 7. 11-28 direct_expense scheduled (8,000 / 1件)
assert(
  bankNovLedger.rows.length === 7,
  `2026-11 の通帳行が 7行に集約される (actual: ${bankNovLedger.rows.length})`
);
assert(
  bankNovLedger.rows.map((r) => r.effectiveDate).join(",") ===
    "2026-11-05,2026-11-10,2026-11-12,2026-11-20,2026-11-25,2026-11-27,2026-11-28",
  "基準日付昇順（銀行通帳順）に整列される"
);

// 逆算ロジック検証:
// 現在残高 200,000 から 12/01(-15,000) を戻すと 11/25時点確定残高 = 215,000
// 11/20時点: 215,000 + 10,000 = 225,000
// 11/12時点: 225,000 + 20,000 = 245,000
// 11/10時点: 245,000 + 4,000 = 249,000
// 11/05時点: 249,000 + 5,000 = 254,000
// (さらに11/05前残高は 254,000 - 250,000 = 4,000)
assert(
  bankNovLedger.rows[0].balanceAfter === 254_000 &&
    bankNovLedger.rows[1].balanceAfter === 249_000 &&
    bankNovLedger.rows[2].balanceAfter === 245_000 &&
    bankNovLedger.rows[3].balanceAfter === 225_000 &&
    bankNovLedger.rows[4].balanceAfter === 215_000,
  "現在残高 (200,000円) と翌月実績 (-15,000円) を起点に各実績行の確定差引残高が正確に逆算される"
);
assert(
  bankNovLedger.rows.slice(0, 5).every((r) => r.isProjectedBalance === false),
  "実績行はすべて isProjectedBalance=false となる"
);

// 1行集約 & アコーディオン内訳検証
const debitNov10Row = bankNovLedger.rows[1];
assert(
  debitNov10Row.totalAmount === 5_000 &&
    debitNov10Row.itemCount === 2 &&
    debitNov10Row.items[0].shopName === "スーパーA" &&
    debitNov10Row.items[0].categoryIcon === "🥦" &&
    debitNov10Row.items[1].shopName === "ドラッグストアB",
  "同日×同一決済手段 (銀行デビット 11/10) が 5,000円・2件として1行集約され、内訳配列も保持される"
);

const cardNov27Row = bankNovLedger.rows[5];
assert(
  cardNov27Row.flowType === "credit_card" &&
    cardNov27Row.isSettled === false &&
    cardNov27Row.totalAmount === 30_000 &&
    cardNov27Row.itemCount === 2 &&
    cardNov27Row.balanceAfter === 170_000 &&
    cardNov27Row.isProjectedBalance === true,
  "クレカ引き落とし予定 (11/27) が scheduledWithdrawalDate 算出含め 30,000円・2件に集約され見込み残高 170,000円になる"
);

const directScheduledRow = bankNovLedger.rows[6];
assert(
  directScheduledRow.flowType === "direct_expense" &&
    directScheduledRow.balanceAfter === 162_000 &&
    directScheduledRow.isProjectedBalance === true,
  "2つ目の予定行 (11/28, -8,000円) の見込み残高が順次減算されて 162,000円になる"
);

// サマリー検証:
// settledIn: 250,000 / settledOut: 5,000 + 4,000 + 20,000 + 10,000 = 39,000 / net: +211,000
// scheduledIn: 0 / scheduledOut: 30,000 + 8,000 = 38,000
// projectedEndBalance = 200,000 - (-15,000) + (-38,000) = 177,000
assert(
  bankNovLedger.summary.settledInTotal === 250_000 &&
    bankNovLedger.summary.settledOutTotal === 39_000 &&
    bankNovLedger.summary.netSettled === 211_000 &&
    bankNovLedger.summary.scheduledInTotal === 0 &&
    bankNovLedger.summary.scheduledOutTotal === 38_000 &&
    bankNovLedger.summary.projectedEndBalance === 177_000,
  "期間サマリー (実績入出金・未精算予定・月末見込み残高) が正確に集計される"
);

// =========================================================
// 3. NISA口座・現金口座・ウォレット口座への振り分けと相手先解決
// =========================================================
console.log("\n--- 3. Target Account Isolation & Counterparty Resolution ---");

const nisaNovLedger = buildAccountLedger({
  targetAccount: accounts[3],
  month: "2026-11",
  accounts,
  paymentMethods,
  categories,
  transactions,
});
assert(
  nisaNovLedger.rows.length === 1 &&
    nisaNovLedger.rows[0].flowType === "transfer_in" &&
    nisaNovLedger.rows[0].direction === "in" &&
    nisaNovLedger.rows[0].totalAmount === 20_000 &&
    nisaNovLedger.rows[0].items[0].counterpartyAccountName === "メイン銀行" &&
    nisaNovLedger.rows[0].balanceAfter === 300_000,
  "NISA口座側で積立投資受入振替が1行入金として抽出され、親明細経由で相手先口座名「メイン銀行」が解決される"
);

const cashNovLedger = buildAccountLedger({
  targetAccount: accounts[1],
  month: "2026-11",
  accounts,
  paymentMethods,
  categories,
  transactions,
});
assert(
  cashNovLedger.rows.length === 2 &&
    cashNovLedger.rows[0].flowType === "cash" &&
    cashNovLedger.rows[0].totalAmount === 1_500 &&
    cashNovLedger.rows[1].flowType === "transfer_in" &&
    cashNovLedger.rows[1].totalAmount === 10_000 &&
    cashNovLedger.rows[1].items[0].counterpartyAccountName === "メイン銀行",
  "現金口座側で現金フォールバック支出と銀行からのATM振替入金のみが抽出される"
);

const walletNovLedger = buildAccountLedger({
  targetAccount: accounts[2],
  month: "2026-11",
  accounts,
  paymentMethods,
  categories,
  transactions,
});
assert(
  walletNovLedger.rows.length === 1 &&
    walletNovLedger.rows[0].flowType === "qr_code" &&
    walletNovLedger.rows[0].totalAmount === 900,
  "ウォレット口座側でQR決済フォールバック支出のみが抽出される"
);

// 同日の実績→予定順序、および残高マイナス見込みケース
const sameDayNegativeLedger = buildAccountLedger({
  targetAccount: { id: "acc_tight", name: "残高少銀行", type: "bank", balance: 10_000 },
  month: "2026-11",
  accounts: [{ id: "acc_tight", name: "残高少銀行", type: "bank", balance: 10_000 }],
  paymentMethods: [
    { id: "pm_t_card", name: "クレカT", type: "credit_card", sourceAccountId: "acc_tight" },
    { id: "pm_t_deb", name: "デビットT", type: "debit_card", sourceAccountId: "acc_tight" },
  ],
  transactions: [
    {
      id: "tx_sd_sched",
      type: "expense",
      date: "2026-10-10",
      amount: 25_000,
      paymentMethodId: "pm_t_card",
      isSettled: false,
      scheduledWithdrawalDate: "2026-11-27",
    },
    {
      id: "tx_sd_settled",
      type: "expense",
      date: "2026-11-27",
      amount: 5_000,
      paymentMethodId: "pm_t_deb",
      isSettled: true,
    },
  ],
});
assert(
  sameDayNegativeLedger.rows.length === 2 &&
    sameDayNegativeLedger.rows[0].isSettled === true &&
    sameDayNegativeLedger.rows[1].isSettled === false &&
    sameDayNegativeLedger.rows[1].balanceAfter === -15_000,
  "同日内で実績行が先・予定行が後に並び、残高不足時の予定残高がマイナス (-15,000円) として算出される"
);

// =========================================================
// 4. API & UI 統合の静的コード検査 (LF正規化)
// =========================================================
console.log("\n--- 4. API & UI Integration Static Checks ---");

const apiPath = path.resolve(process.cwd(), "src/app/api/accounts/ledger/route.ts");
const apiSrc = fs.readFileSync(apiPath, "utf-8").replace(/\r\n/g, "\n");
assert(
  apiSrc.includes("getCurrentSession()") &&
    apiSrc.includes("getTenantDb(session.schemaName)") &&
    apiSrc.includes("buildAccountLedger(") &&
    apiSrc.includes("isNull(schema.transactions.deletedAt)"),
  "API route.ts が認証・テナント分離・論理削除除外・buildAccountLedger を正しく使用している"
);

const legacySectionPath = path.resolve(process.cwd(), "src/components/AccountLedgerSection.tsx");
assert(
  !fs.existsSync(legacySectionPath),
  "旧インラインセクション AccountLedgerSection.tsx が削除されている"
);

const modalPath = path.resolve(process.cwd(), "src/components/AccountLedgerModal.tsx");
const modalSrc = fs.readFileSync(modalPath, "utf-8").replace(/\r\n/g, "\n");
assert(
  modalSrc.includes("/api/accounts/ledger") &&
    modalSrc.includes("expandedKeys") &&
    modalSrc.includes("toggleRowExpanded") &&
    modalSrc.includes("row.items"),
  "AccountLedgerModal.tsx が通帳API連携とアコーディオン展開機能を備えている"
);
assert(
  modalSrc.includes('role="dialog"') &&
    modalSrc.includes('aria-modal="true"') &&
    modalSrc.includes('e.key === "Escape"') &&
    modalSrc.includes("onClick={onClose}"),
  "AccountLedgerModal.tsx がダイアログ属性・Escapeキーおよびクローズ操作に対応している"
);
assert(
  !modalSrc.includes("onSelectAccount") &&
    !modalSrc.includes("selectedAccountId") &&
    !modalSrc.includes("<select"),
  "AccountLedgerModal.tsx が開いた口座専用であり別口座切替UIを搭載していない"
);

const accountsTabPath = path.resolve(process.cwd(), "src/components/AccountsTab.tsx");
const accountsTabSrc = fs.readFileSync(accountsTabPath, "utf-8").replace(/\r\n/g, "\n");
assert(
  !accountsTabSrc.includes("AccountLedgerSection") &&
    accountsTabSrc.includes("AccountLedgerModal") &&
    accountsTabSrc.includes("setSelectedAccForLedger(acc)") &&
    accountsTabSrc.includes("activeLedgerAccount"),
  "AccountsTab.tsx が旧インラインセクションを削除し、口座行クリックで AccountLedgerModal を起動する構成になっている"
);
assert(
  accountsTabSrc.includes("e.stopPropagation()") &&
    accountsTabSrc.includes("setSelectedAccForEdit(acc)") &&
    accountsTabSrc.includes("EditAccountModal"),
  "AccountsTab.tsx の鉛筆編集ボタンが stopPropagation で行クリックから分離され EditAccountModal を起動する"
);

console.log("\n=================================================");
console.log("🎉 すべての口座・ウォレット別出納（通帳ビュー）単体テストに合格しました！");
console.log("=================================================");
