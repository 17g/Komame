/**
 * Komame 決済手段種別表示ラベル・正規化・クレジットカード日付設定 単体テスト & 静的検査スクリプト (Phase 16 / Phase 21)
 *
 * 実行方法: npx tsx scripts/test-payment-method-unit.ts
 * 検証対象:
 *   1. getPaymentMethodTypeLabel (credit_card / qr_code / debit_card / direct_debit / cash / フォールバック)
 *   2. normalizePaymentMethodType (既存互換 direct_debit -> debit_card 統一含む)
 *   3. PAYMENT_METHOD_TYPE_OPTIONS の4種定義とラベル整合性
 *   4. parseValidCreditCardDay / parseValidWithdrawalMonthOffset の境界値・異常系
 *   5. calculateWithdrawalDate の 29〜31日小の月末日丸め (平年2月 / 閏年2月 / 4月)
 *   6. formatCreditCardDay / formatWithdrawalMonthOffset / プリセット選択肢 / 自由入力検証
 *   7. CreditCardDayField / AccountsTab / AddAccountModal / EditPaymentMethodModal / api/accounts の静的コード検査
 */

import fs from "fs";
import path from "path";
import {
  calculateWithdrawalDate,
  CREDIT_CARD_CLOSING_DAY_OPTIONS,
  CREDIT_CARD_END_OF_MONTH,
  CREDIT_CARD_MAX_DAY,
  CREDIT_CARD_MIN_DAY,
  CREDIT_CARD_MONTH_OFFSET_OPTIONS,
  CREDIT_CARD_WITHDRAWAL_DAY_OPTIONS,
  formatCreditCardDay,
  formatWithdrawalMonthOffset,
  getPaymentMethodTypeLabel,
  normalizePaymentMethodType,
  parseValidCreditCardDay,
  parseValidWithdrawalMonthOffset,
  PAYMENT_METHOD_TYPE_OPTIONS,
} from "../src/lib/utils";
import {
  CUSTOM_DAY_OPTION_VALUE,
  isPresetCreditCardDay,
  validateCustomCreditCardDay,
} from "../src/components/CreditCardDayField";

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ [ASSERTION FAILED]: ${message}`);
    throw new Error(message);
  } else {
    console.log(`✅ [PASS]: ${message}`);
  }
}

console.log("=================================================");
console.log("💳 Komame Payment Method Type Unit Tests");
console.log("=================================================\n");

// =========================================================
// 1. getPaymentMethodTypeLabel の検証
// =========================================================
console.log("--- 1. getPaymentMethodTypeLabel Mapping ---");

assert(
  getPaymentMethodTypeLabel("credit_card") === "クレジットカード",
  'credit_card -> "クレジットカード"'
);
assert(
  getPaymentMethodTypeLabel("qr_code") === "QR・バーコード決済",
  'qr_code -> "QR・バーコード決済"'
);
assert(
  getPaymentMethodTypeLabel("debit_card") === "引落・デビットカード",
  'debit_card -> "引落・デビットカード"'
);
assert(
  getPaymentMethodTypeLabel("direct_debit") === "引落・デビットカード",
  'direct_debit (legacy) -> "引落・デビットカード"'
);
assert(getPaymentMethodTypeLabel("cash") === "現金", 'cash -> "現金"');
assert(getPaymentMethodTypeLabel(undefined) === "現金", 'undefined fallback -> "現金"');
assert(getPaymentMethodTypeLabel(null) === "現金", 'null fallback -> "現金"');
assert(getPaymentMethodTypeLabel("unknown_type") === "現金", 'unknown fallback -> "現金"');

// =========================================================
// 2. normalizePaymentMethodType の検証
// =========================================================
console.log("\n--- 2. normalizePaymentMethodType Normalization ---");

assert(
  normalizePaymentMethodType("credit_card") === "credit_card",
  'normalize("credit_card") === "credit_card"'
);
assert(
  normalizePaymentMethodType("qr_code") === "qr_code",
  'normalize("qr_code") === "qr_code"'
);
assert(
  normalizePaymentMethodType("debit_card") === "debit_card",
  'normalize("debit_card") === "debit_card"'
);
assert(
  normalizePaymentMethodType("direct_debit") === "debit_card",
  'normalize("direct_debit") === "debit_card" (既存互換統一)'
);
assert(
  normalizePaymentMethodType("cash") === "cash",
  'normalize("cash") === "cash"'
);
assert(
  normalizePaymentMethodType(undefined) === "credit_card",
  'normalize(undefined) === "credit_card"'
);
assert(
  normalizePaymentMethodType("invalid") === "credit_card",
  'normalize("invalid") === "credit_card"'
);

// =========================================================
// 3. PAYMENT_METHOD_TYPE_OPTIONS の4種定義検証
// =========================================================
console.log("\n--- 3. PAYMENT_METHOD_TYPE_OPTIONS Consistency ---");

assert(PAYMENT_METHOD_TYPE_OPTIONS.length === 4, "選択肢はちょうど4種であること");
assert(
  PAYMENT_METHOD_TYPE_OPTIONS.map((o) => o.value).join(",") ===
    "credit_card,qr_code,debit_card,cash",
  "選択肢のDB内部値順序が credit_card, qr_code, debit_card, cash であること"
);
for (const opt of PAYMENT_METHOD_TYPE_OPTIONS) {
  assert(
    opt.label === getPaymentMethodTypeLabel(opt.value),
    `Option ${opt.value} label ("${opt.label}") matches getPaymentMethodTypeLabel`
  );
}
assert(
  !PAYMENT_METHOD_TYPE_OPTIONS.some((o) => (o.value as string) === "direct_debit"),
  "新規・編集セレクト選択肢に direct_debit が含まれないこと"
);

// =========================================================
// 4. クレジットカード日付・オフセット境界値バリデーション検証 (Phase 21)
// =========================================================
console.log("\n--- 4. Credit Card Day & Month Offset Validation ---");

assert(CREDIT_CARD_MIN_DAY === 1, "CREDIT_CARD_MIN_DAY === 1");
assert(CREDIT_CARD_MAX_DAY === 31, "CREDIT_CARD_MAX_DAY === 31");
assert(CREDIT_CARD_END_OF_MONTH === 99, "CREDIT_CARD_END_OF_MONTH === 99");

// 正常値: 1〜31 および 99（数値・文字列）
for (let d = 1; d <= 31; d++) {
  assert(parseValidCreditCardDay(d) === d, `parseValidCreditCardDay(${d}) === ${d}`);
}
assert(parseValidCreditCardDay("1") === 1, 'parseValidCreditCardDay("1") === 1');
assert(parseValidCreditCardDay("25") === 25, 'parseValidCreditCardDay("25") === 25');
assert(parseValidCreditCardDay(" 31 ") === 31, 'parseValidCreditCardDay(" 31 ") === 31');
assert(parseValidCreditCardDay(99) === 99, "parseValidCreditCardDay(99) === 99");
assert(parseValidCreditCardDay("99") === 99, 'parseValidCreditCardDay("99") === 99');

// 異常値: 0, 32, 98, 100, 負数, 小数, 非数値, 空文字, null, undefined
const invalidDays: unknown[] = [
  0,
  "0",
  -1,
  "-5",
  32,
  "32",
  98,
  "98",
  100,
  "100",
  15.5,
  "15.5",
  "15日",
  "",
  "   ",
  null,
  undefined,
  NaN,
  Infinity,
  {},
];
for (const bad of invalidDays) {
  assert(
    parseValidCreditCardDay(bad) === null,
    `parseValidCreditCardDay(${JSON.stringify(bad)}) === null`
  );
}

// 引き落とし月オフセット: 0 | 1 | 2 のみ許容
assert(parseValidWithdrawalMonthOffset(0) === 0, "parseValidWithdrawalMonthOffset(0) === 0");
assert(parseValidWithdrawalMonthOffset("0") === 0, 'parseValidWithdrawalMonthOffset("0") === 0');
assert(parseValidWithdrawalMonthOffset(1) === 1, "parseValidWithdrawalMonthOffset(1) === 1");
assert(parseValidWithdrawalMonthOffset("1") === 1, 'parseValidWithdrawalMonthOffset("1") === 1');
assert(parseValidWithdrawalMonthOffset(2) === 2, "parseValidWithdrawalMonthOffset(2) === 2");
assert(parseValidWithdrawalMonthOffset("2") === 2, 'parseValidWithdrawalMonthOffset("2") === 2');
for (const badOffset of [-1, 3, "3", 1.5, "1.5", "", null, undefined, "next"]) {
  assert(
    parseValidWithdrawalMonthOffset(badOffset) === null,
    `parseValidWithdrawalMonthOffset(${JSON.stringify(badOffset)}) === null`
  );
}

// =========================================================
// 5. calculateWithdrawalDate 小の月末日丸め検証 (29〜31日 / 99)
// =========================================================
console.log("\n--- 5. calculateWithdrawalDate Small-Month Rounding ---");

// 締め日31日・平年2月 (2026-02 は28日まで): 2/28 は締め日以内 -> 翌月引き落とし
assert(
  calculateWithdrawalDate("2026-02-28", 31, 27, 1) === "2026-03-27",
  "締め日31日・平年2/28利用 -> 翌月(2026-03-27)引き落とし"
);
// 締め日29日・平年2月 (2026-02 は28日まで): 2/28 は締め日以内 -> 翌月引き落とし
assert(
  calculateWithdrawalDate("2026-02-28", 29, 27, 1) === "2026-03-27",
  "締め日29日・平年2/28利用 -> 翌月(2026-03-27)引き落とし"
);
// 締め日29日・閏年2月 (2024-02 は29日まで): 2/29 は締め日以内 -> 翌月引き落とし
assert(
  calculateWithdrawalDate("2024-02-29", 29, 27, 1) === "2024-03-27",
  "締め日29日・閏年2/29利用 -> 翌月(2024-03-27)引き落とし"
);
// 締め日30日・平年2月 (2/28丸め) かつ引き落とし日31日 -> 3月は31日なので3/31、4月は30日なので4/30
assert(
  calculateWithdrawalDate("2026-02-15", 30, 31, 1) === "2026-03-31",
  "締め日30日・引落日31日・2026-02-15利用 -> 2026-03-31"
);
assert(
  calculateWithdrawalDate("2026-03-15", 30, 31, 1) === "2026-04-30",
  "締め日30日・引落日31日・2026-03-15利用 -> 4月小の月末日丸め(2026-04-30)"
);
// 引き落とし日31日・1月利用 -> 平年2月は 2/28 に丸め、閏年2月は 2/29 に丸め
assert(
  calculateWithdrawalDate("2026-01-15", 25, 31, 1) === "2026-02-28",
  "引落日31日・2026-01-15利用(平年) -> 2026-02-28"
);
assert(
  calculateWithdrawalDate("2024-01-15", 25, 31, 1) === "2024-02-29",
  "引落日31日・2024-01-15利用(閏年) -> 2024-02-29"
);
// 締め日31日・4月(30日まで) 4/30 は締め日以内 -> 翌月
assert(
  calculateWithdrawalDate("2026-04-30", 31, 25, 1) === "2026-05-25",
  "締め日31日・4/30利用 -> 翌月(2026-05-25)"
);
// 任意日25日締め: 当日は締め内、翌日は翌々月引き落としへ繰り越し
assert(
  calculateWithdrawalDate("2026-05-25", 25, 10, 1) === "2026-06-10",
  "締め日25日・5/25利用 -> 翌月(2026-06-10)"
);
assert(
  calculateWithdrawalDate("2026-05-26", 25, 10, 1) === "2026-07-10",
  "締め日25日・5/26利用(締め後) -> 翌々月(2026-07-10)"
);
// 当月(offset=0)・翌々月(offset=2)・月末(99)
assert(
  calculateWithdrawalDate("2026-05-10", 15, 27, 0) === "2026-05-27",
  "offset=0(当月)・5/10利用 -> 2026-05-27"
);
assert(
  calculateWithdrawalDate("2026-05-10", 99, 99, 2) === "2026-07-31",
  "closingDay=99, withdrawalDay=99, offset=2 -> 2026-07-31"
);

// =========================================================
// 6. 表記フォーマット・プリセット定数・自由入力検証
// =========================================================
console.log("\n--- 6. Formatters, Presets & Custom Field Helpers ---");

assert(formatCreditCardDay(99) === "月末", 'formatCreditCardDay(99) === "月末"');
assert(
  formatCreditCardDay(99, "End of month") === "End of month",
  "formatCreditCardDay(99, customLabel) returns customLabel"
);
assert(formatCreditCardDay(1) === "1日", 'formatCreditCardDay(1) === "1日"');
assert(formatCreditCardDay(25) === "25日", 'formatCreditCardDay(25) === "25日"');
assert(formatCreditCardDay(31) === "31日", 'formatCreditCardDay(31) === "31日"');
assert(
  formatCreditCardDay(27, "End of month", "") === "27",
  'formatCreditCardDay(27, "End of month", "") === "27" (英語モード単位なし)'
);
assert(formatCreditCardDay(null) === "", 'formatCreditCardDay(null) === ""');
assert(formatCreditCardDay(0) === "", 'formatCreditCardDay(0) === ""');
assert(formatCreditCardDay(32) === "", 'formatCreditCardDay(32) === ""');

assert(formatWithdrawalMonthOffset(0) === "当月", 'formatWithdrawalMonthOffset(0) === "当月"');
assert(formatWithdrawalMonthOffset(1) === "翌月", 'formatWithdrawalMonthOffset(1) === "翌月"');
assert(formatWithdrawalMonthOffset(2) === "翌々月", 'formatWithdrawalMonthOffset(2) === "翌々月"');
assert(formatWithdrawalMonthOffset(undefined) === "翌月", 'formatWithdrawalMonthOffset(undefined) === "翌月"');

assert(
  CREDIT_CARD_CLOSING_DAY_OPTIONS.map((o) => o.value).join(",") === "99,10,15,20",
  "締め日プリセット順序が 99, 10, 15, 20 であること"
);
assert(
  CREDIT_CARD_WITHDRAWAL_DAY_OPTIONS.map((o) => o.value).join(",") === "27,10,26,4,99",
  "引き落とし日プリセット順序が 27, 10, 26, 4, 99 であること"
);
assert(
  CREDIT_CARD_MONTH_OFFSET_OPTIONS.map((o) => o.value).join(",") === "1,2,0",
  "引き落とし月オフセット選択肢が 1, 2, 0 であること"
);
assert(CUSTOM_DAY_OPTION_VALUE === "custom", 'CUSTOM_DAY_OPTION_VALUE === "custom"');

assert(
  isPresetCreditCardDay("99", CREDIT_CARD_CLOSING_DAY_OPTIONS) === true,
  'isPresetCreditCardDay("99", closing) === true'
);
assert(
  isPresetCreditCardDay("25", CREDIT_CARD_CLOSING_DAY_OPTIONS) === false,
  'isPresetCreditCardDay("25", closing) === false (プリセット外 -> 自由入力自動選択)'
);
assert(
  isPresetCreditCardDay("27", CREDIT_CARD_WITHDRAWAL_DAY_OPTIONS) === true,
  'isPresetCreditCardDay("27", withdrawal) === true'
);
assert(
  isPresetCreditCardDay("31", CREDIT_CARD_WITHDRAWAL_DAY_OPTIONS) === false,
  'isPresetCreditCardDay("31", withdrawal) === false (プリセット外 -> 自由入力自動選択)'
);

assert(validateCustomCreditCardDay("1", "締め日") === null, 'validateCustomCreditCardDay("1") passes');
assert(validateCustomCreditCardDay("25", "締め日") === null, 'validateCustomCreditCardDay("25") passes');
assert(validateCustomCreditCardDay("31", "引き落とし日") === null, 'validateCustomCreditCardDay("31") passes');
assert(validateCustomCreditCardDay("", "締め日") !== null, 'validateCustomCreditCardDay("") errors');
assert(validateCustomCreditCardDay("0", "締め日") !== null, 'validateCustomCreditCardDay("0") errors');
assert(validateCustomCreditCardDay("32", "引き落とし日") !== null, 'validateCustomCreditCardDay("32") errors');
assert(validateCustomCreditCardDay("99", "締め日") !== null, 'validateCustomCreditCardDay("99") errors in custom input');
assert(validateCustomCreditCardDay("15.5", "締め日") !== null, 'validateCustomCreditCardDay("15.5") errors');

// =========================================================
// 7. UIコンポーネント & API の静的コード検査 (LF正規化)
// =========================================================
console.log("\n--- 7. Static Code Checks on Account/Payment Method UI & API ---");

const readNormalized = (relPath: string): string =>
  fs.readFileSync(path.resolve(process.cwd(), relPath), "utf-8").replace(/\r\n/g, "\n");

const dayFieldSrc = readNormalized("src/components/CreditCardDayField.tsx");
assert(
  dayFieldSrc.includes('type="number"') &&
    dayFieldSrc.includes('inputMode="numeric"') &&
    dayFieldSrc.includes("min={CREDIT_CARD_MIN_DAY}") &&
    dayFieldSrc.includes("max={CREDIT_CARD_MAX_DAY}"),
  "CreditCardDayField.tsx renders numeric input with min=1 and max=31"
);
assert(
  dayFieldSrc.includes("CUSTOM_DAY_OPTION_VALUE") && dayFieldSrc.includes("isPresetCreditCardDay"),
  "CreditCardDayField.tsx manages preset/custom mode via shared helpers"
);

const accountsTabSrc = readNormalized("src/components/AccountsTab.tsx");
assert(
  accountsTabSrc.includes("getPaymentMethodTypeLabel(pm.type)"),
  "AccountsTab.tsx uses getPaymentMethodTypeLabel(pm.type)"
);
assert(
  accountsTabSrc.includes("formatCreditCardDay(pm.closingDay") &&
    accountsTabSrc.includes("formatCreditCardDay(pm.withdrawalDay") &&
    accountsTabSrc.includes("formatWithdrawalMonthOffset(pm.withdrawalMonthOffset)"),
  "AccountsTab.tsx formats credit card closing/withdrawal days and month offset (99 -> 月末)"
);
assert(
  !accountsTabSrc.includes('"デビットカード"'),
  'AccountsTab.tsx has no legacy standalone "デビットカード" label'
);

const addModalSrc = readNormalized("src/components/AddAccountModal.tsx");
assert(
  addModalSrc.includes("PAYMENT_METHOD_TYPE_OPTIONS"),
  "AddAccountModal.tsx renders PAYMENT_METHOD_TYPE_OPTIONS"
);
assert(
  addModalSrc.includes("CreditCardDayField") &&
    addModalSrc.includes("CREDIT_CARD_CLOSING_DAY_OPTIONS") &&
    addModalSrc.includes("CREDIT_CARD_WITHDRAWAL_DAY_OPTIONS") &&
    addModalSrc.includes("CREDIT_CARD_MONTH_OFFSET_OPTIONS"),
  "AddAccountModal.tsx uses shared CreditCardDayField and preset constants"
);
assert(
  addModalSrc.includes('pmType === "credit_card" || pmType === "debit_card"'),
  "AddAccountModal.tsx preserves bank-only source account constraint for debit_card"
);
assert(
  !addModalSrc.includes(">デビットカード<"),
  'AddAccountModal.tsx has no legacy ">デビットカード<" option'
);

const editModalSrc = readNormalized("src/components/EditPaymentMethodModal.tsx");
assert(
  editModalSrc.includes("normalizePaymentMethodType(paymentMethod.type)"),
  "EditPaymentMethodModal.tsx normalizes existing paymentMethod.type (including direct_debit)"
);
assert(
  editModalSrc.includes("PAYMENT_METHOD_TYPE_OPTIONS"),
  "EditPaymentMethodModal.tsx renders PAYMENT_METHOD_TYPE_OPTIONS"
);
assert(
  editModalSrc.includes("CreditCardDayField") &&
    editModalSrc.includes("isPresetCreditCardDay") &&
    editModalSrc.includes("CREDIT_CARD_CLOSING_DAY_OPTIONS") &&
    editModalSrc.includes("CREDIT_CARD_WITHDRAWAL_DAY_OPTIONS") &&
    editModalSrc.includes("CREDIT_CARD_MONTH_OFFSET_OPTIONS"),
  "EditPaymentMethodModal.tsx uses shared CreditCardDayField and auto-detects custom preset values"
);
assert(
  editModalSrc.includes('type === "credit_card" || type === "debit_card"'),
  "EditPaymentMethodModal.tsx preserves bank-only source account constraint for debit_card"
);
assert(
  !editModalSrc.includes(">デビットカード<"),
  'EditPaymentMethodModal.tsx has no legacy ">デビットカード<" option'
);

const accountsApiSrc = readNormalized("src/app/api/accounts/route.ts");
assert(
  accountsApiSrc.includes("parseValidCreditCardDay") &&
    accountsApiSrc.includes("parseValidWithdrawalMonthOffset") &&
    accountsApiSrc.includes("validateCreditCardScheduleFields"),
  "src/app/api/accounts/route.ts validates credit card closing/withdrawal days and month offset"
);

console.log("\n=================================================");
console.log("🎉 ALL PAYMENT METHOD TYPE & CREDIT CARD DAY UNIT TESTS PASSED!");
console.log("=================================================");
