/**
 * クレジットカード月毎引き落とし予定額・累積残高ベース過不足チェック 単体テスト (Phase 18.3)
 *
 * 実行方法: npx tsx scripts/test-credit-card-schedule-unit.ts
 * 検証対象:
 *   1. 複数月グルーピング・引き落とし予定日昇順ソート & 確定済み/他種別明細除外
 *   2. 累積残高ベースの3段階シグナル判定:
 *      - 全月充足 (sufficient)
 *      - 直近月充足 → 翌月注意 (warning) / 翌月不足 (shortage)
 *      - 直近月から不足 (shortage)
 *      - 各月不足額合計と全体不足額の一致 (warningのみ / shortageのみ / 遷移ケース)
 *   3. 引き落とし元口座未設定時の世帯全体残高フォールバック
 *   4. 複数クレジットカードの独立集計・全体最悪シグナル (overallSignal) & 全カード合算
 *   5. scheduledWithdrawalDate 未設定時の締め日・引き落とし日・月オフセットフォールバック算出
 *   6. DashboardTab.tsx における純粋関数連携の静的コード検査
 */

import fs from "fs";
import path from "path";
import {
  evaluateFundingStatus,
  resolveTransactionWithdrawalDate,
  summarizeCreditCardSettlement,
  summarizeAllCreditCards,
} from "../src/lib/credit-card-helpers";
import type { AccountItem, PaymentMethodItem, TransactionItem } from "../src/types";

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ [ASSERTION FAILED]: ${message}`);
    throw new Error(message);
  }
  console.log(`✅ [PASS]: ${message}`);
}

function makeAccount(overrides: Partial<AccountItem> = {}): AccountItem {
  return {
    id: "acc_main_bank",
    name: "メイン銀行",
    type: "bank",
    balance: 200_000,
    sortOrder: 1,
    isActive: true,
    reservedAmount: 0,
    availableBalance: 200_000,
    ...overrides,
  };
}

function makeCard(overrides: Partial<PaymentMethodItem> = {}): PaymentMethodItem {
  return {
    id: "pm_card_a",
    name: "メインクレカ",
    type: "credit_card",
    sourceAccountId: "acc_main_bank",
    sourceAccountName: "メイン銀行",
    closingDay: 99,
    withdrawalDay: 27,
    withdrawalMonthOffset: 1,
    isActive: true,
    ...overrides,
  };
}

function makeTx(overrides: Partial<TransactionItem> = {}): TransactionItem {
  return {
    id: `tx_${Math.random().toString(36).slice(2, 8)}`,
    userId: "usr_1",
    type: "expense",
    date: "2026-10-10",
    amount: 10_000,
    paymentMethodId: "pm_card_a",
    paymentMethodName: "メインクレカ",
    isSettled: false,
    scheduledWithdrawalDate: "2026-11-27",
    createdAt: "2026-10-10T10:00:00Z",
    ...overrides,
  };
}

console.log("=================================================");
console.log("💳 Komame Credit Card Monthly Schedule Unit Tests");
console.log("=================================================\n");

// =========================================================
// 1. 複数月グルーピング・昇順ソート・対象外明細の除外
// =========================================================
console.log("--- 1. Monthly Grouping, Ascending Sort & Filtering ---");

const cardA = makeCard();
const bankMain = makeAccount({ id: "acc_main_bank", balance: 300_000, reservedAmount: 50_000 });

const mixedTxs: TransactionItem[] = [
  // 2027-01 (あえて逆順で投入)
  makeTx({ id: "tx_jan_1", date: "2026-12-05", amount: 15_000, scheduledWithdrawalDate: "2027-01-27" }),
  // 2026-11 (2件合算)
  makeTx({ id: "tx_nov_1", date: "2026-10-03", amount: 22_000, scheduledWithdrawalDate: "2026-11-27" }),
  makeTx({ id: "tx_nov_2", date: "2026-10-18", amount: 8_000, scheduledWithdrawalDate: "2026-11-27" }),
  // 2026-12
  makeTx({ id: "tx_dec_1", date: "2026-11-12", amount: 45_000, scheduledWithdrawalDate: "2026-12-28" }),
  // 精算済みは除外
  makeTx({ id: "tx_settled", date: "2026-09-10", amount: 99_000, scheduledWithdrawalDate: "2026-10-27", isSettled: true }),
  // 収入・振替は除外
  makeTx({ id: "tx_income", type: "income", date: "2026-10-20", amount: 100_000, scheduledWithdrawalDate: "2026-11-27" }),
  makeTx({ id: "tx_transfer", type: "transfer", date: "2026-10-21", amount: 50_000, scheduledWithdrawalDate: "2026-11-27" }),
  // 別カードの明細は除外
  makeTx({ id: "tx_other_card", paymentMethodId: "pm_card_b", paymentMethodName: "サブクレカ", amount: 77_000, scheduledWithdrawalDate: "2026-11-27" }),
];

const groupedSummary = summarizeCreditCardSettlement({
  paymentMethod: cardA,
  transactions: mixedTxs,
  accounts: [bankMain],
  referenceDate: "2026-11-01",
});

assert(groupedSummary.unsettledCount === 4, "未精算クレカ支出のみ 4件が集計される");
assert(groupedSummary.totalAmount === 90_000, "未精算合計額が 90,000円である");
assert(groupedSummary.nextWithdrawalDate === "2026-11-27", "直近引き落とし予定日が 2026-11-27 である");
assert(groupedSummary.diffDays === 26, "2026-11-01 基準のカウントダウン日数が 26日である");
assert(groupedSummary.monthlySchedules.length === 3, "3ヶ月分 (2026-11, 2026-12, 2027-01) にグルーピングされる");
assert(
  groupedSummary.monthlySchedules.map((m) => m.yearMonth).join(",") === "2026-11,2026-12,2027-01",
  "引き落とし予定月の昇順（直近月から順）に整列される"
);
assert(
  groupedSummary.monthlySchedules[0].amount === 30_000 &&
    groupedSummary.monthlySchedules[0].count === 2 &&
    groupedSummary.monthlySchedules[0].isNearestMonth === true,
  "直近月 2026-11 は 2件合算 30,000円・isNearestMonth=true である"
);
assert(
  groupedSummary.monthlySchedules[1].isNearestMonth === false &&
    groupedSummary.monthlySchedules[2].isNearestMonth === false,
  "2ヶ月目以降は isNearestMonth=false である"
);

// =========================================================
// 2. 累積残高ベースの3段階シグナル判定と不足額検証
// =========================================================
console.log("\n--- 2. Cumulative Balance 3-Tier Signal & Shortage Checks ---");

// 2-A: 全月充足 (sufficient)
assert(
  groupedSummary.signal === "sufficient" &&
    groupedSummary.shortageAmount === 0 &&
    groupedSummary.monthlySchedules.every((m) => m.signal === "sufficient" && m.shortageAmount === 0),
  "残高十分時は全体および全月が sufficient (不足額 0) になる"
);

// 2-B: 直近月充足 → 2ヶ月目 warning → 3ヶ月目 shortage（混合遷移）
const tightAccount = makeAccount({
  id: "acc_main_bank",
  balance: 100_000,
  reservedAmount: 40_000, // available = 60,000
});
const multiTierTxs: TransactionItem[] = [
  makeTx({ amount: 50_000, scheduledWithdrawalDate: "2026-11-27" }), // 1月目: avail 60k >= 50k -> sufficient (残 avail 10k, bal 50k)
  makeTx({ amount: 30_000, scheduledWithdrawalDate: "2026-12-27" }), // 2月目: avail 10k < 30k, bal 50k >= 30k -> warning, shortage 20k (残 avail -20k, bal 20k)
  makeTx({ amount: 40_000, scheduledWithdrawalDate: "2027-01-27" }), // 3月目: bal 20k < 40k -> shortage, shortage 20k (残 bal -20k)
];
const mixedSignalSummary = summarizeCreditCardSettlement({
  paymentMethod: cardA,
  transactions: multiTierTxs,
  accounts: [tightAccount],
  referenceDate: "2026-11-01",
});

assert(
  mixedSignalSummary.monthlySchedules[0].signal === "sufficient" &&
    mixedSignalSummary.monthlySchedules[0].shortageAmount === 0 &&
    mixedSignalSummary.monthlySchedules[0].remainingAvailableAfter === 10_000,
  "直近月は利用可能残高 60,000円 >= 50,000円 のため sufficient、残利用可能額 10,000円"
);
assert(
  mixedSignalSummary.monthlySchedules[1].signal === "warning" &&
    mixedSignalSummary.monthlySchedules[1].shortageAmount === 20_000 &&
    mixedSignalSummary.monthlySchedules[1].remainingBalanceAfter === 20_000,
  "2ヶ月目は利用可能残高不足・総残高充足のため warning（貯蓄枠充当必要額 20,000円）"
);
assert(
  mixedSignalSummary.monthlySchedules[2].signal === "shortage" &&
    mixedSignalSummary.monthlySchedules[2].shortageAmount === 20_000 &&
    mixedSignalSummary.monthlySchedules[2].remainingBalanceAfter === -20_000,
  "3ヶ月目は累積総残高 20,000円 < 40,000円 のため shortage（口座不足額 20,000円）"
);
assert(
  mixedSignalSummary.signal === "shortage" && mixedSignalSummary.shortageAmount === 20_000,
  "全体シグナルが shortage、全体不足額 20,000円（total 120,000 - balance 100,000）になる"
);

// 2-C: 直近月から不足 (shortage) & 全月不足額合計と全体不足額の一致
const lowAccount = makeAccount({ id: "acc_main_bank", balance: 50_000, reservedAmount: 0 });
const allShortageTxs: TransactionItem[] = [
  makeTx({ amount: 70_000, scheduledWithdrawalDate: "2026-11-27" }), // shortage: 20,000
  makeTx({ amount: 30_000, scheduledWithdrawalDate: "2026-12-27" }), // shortage: 30,000
  makeTx({ amount: 15_000, scheduledWithdrawalDate: "2027-01-27" }), // shortage: 15,000
];
const allShortageSummary = summarizeCreditCardSettlement({
  paymentMethod: cardA,
  transactions: allShortageTxs,
  accounts: [lowAccount],
  referenceDate: "2026-11-01",
});
const sumMonthlyShortages = allShortageSummary.monthlySchedules.reduce(
  (sum, m) => sum + m.shortageAmount,
  0
);
assert(
  allShortageSummary.monthlySchedules[0].signal === "shortage" &&
    allShortageSummary.monthlySchedules[0].shortageAmount === 20_000 &&
    allShortageSummary.monthlySchedules[1].shortageAmount === 30_000 &&
    allShortageSummary.monthlySchedules[2].shortageAmount === 15_000,
  "直近月から不足する場合に各月の口座不足額が累積マイナスを二重計上せず正確に算出される"
);
assert(
  sumMonthlyShortages === allShortageSummary.shortageAmount && allShortageSummary.shortageAmount === 65_000,
  "全月不足時の各月不足額合計 (65,000円) と全体不足額 (65,000円) が一致する"
);

// 2-D: warning のみ発生ケースにおける各月充当額合計と全体充当額の一致
const warningOnlyTxs: TransactionItem[] = [
  makeTx({ amount: 50_000, scheduledWithdrawalDate: "2026-11-27" }), // avail 60k -> sufficient (0), remAvail 10k
  makeTx({ amount: 25_000, scheduledWithdrawalDate: "2026-12-27" }), // warning: 15,000, remAvail -15k
  makeTx({ amount: 15_000, scheduledWithdrawalDate: "2027-01-27" }), // warning: 15,000, remAvail -30k (total 90k <= bal 100k)
];
const warningOnlySummary = summarizeCreditCardSettlement({
  paymentMethod: cardA,
  transactions: warningOnlyTxs,
  accounts: [tightAccount],
  referenceDate: "2026-11-01",
});
const sumWarningShortages = warningOnlySummary.monthlySchedules.reduce(
  (sum, m) => sum + m.shortageAmount,
  0
);
assert(
  warningOnlySummary.signal === "warning" &&
    sumWarningShortages === warningOnlySummary.shortageAmount &&
    warningOnlySummary.shortageAmount === 30_000,
  "貯蓄枠充当のみケースで各月充当必要額合計 (30,000円) と全体充当必要額 (30,000円) が一致する"
);

// 境界値確認: evaluateFundingStatus
assert(
  evaluateFundingStatus(0, 0, 0).signal === "sufficient" &&
    evaluateFundingStatus(50_000, 50_000, 50_000).signal === "sufficient" &&
    evaluateFundingStatus(50_000, 50_000, 49_999).signal === "warning" &&
    evaluateFundingStatus(50_000, 49_999, 49_999).signal === "shortage",
  "evaluateFundingStatus の境界値 (amount == available / amount == balance) が仕様通り判定される"
);

// =========================================================
// 3. 引き落とし元口座未設定時の世帯全体残高フォールバック
// =========================================================
console.log("\n--- 3. Unlinked Source Account Household Fallback ---");

const unlinkedCard = makeCard({
  id: "pm_card_unlinked",
  name: "未紐付けカード",
  sourceAccountId: undefined,
  sourceAccountName: undefined,
});
const householdAccounts: AccountItem[] = [
  makeAccount({ id: "acc_1", balance: 80_000, reservedAmount: 30_000 }), // avail 50k
  makeAccount({ id: "acc_2", name: "現金財布", type: "cash", balance: 20_000, reservedAmount: 0 }), // avail 20k
]; // totalAssets = 100,000 / householdAvailable = 70,000

const unlinkedSummary = summarizeCreditCardSettlement({
  paymentMethod: unlinkedCard,
  transactions: [
    makeTx({ paymentMethodId: "pm_card_unlinked", amount: 60_000, scheduledWithdrawalDate: "2026-11-27" }), // sufficient (remAvail 10k)
    makeTx({ paymentMethodId: "pm_card_unlinked", amount: 25_000, scheduledWithdrawalDate: "2026-12-27" }), // warning (15k)
  ],
  accounts: householdAccounts,
  referenceDate: "2026-11-01",
});

assert(unlinkedSummary.isUsingHouseholdFallback === true, "口座未設定時は isUsingHouseholdFallback=true になる");
assert(
  unlinkedSummary.sourceAccount === undefined &&
    unlinkedSummary.accountBalance === 0 &&
    unlinkedSummary.comparisonBalance === 100_000 &&
    unlinkedSummary.comparisonAvailable === 70_000,
  "口座未設定時は世帯総資産 100,000円・世帯利用可能額 70,000円で突合される"
);
assert(
  unlinkedSummary.monthlySchedules[0].signal === "sufficient" &&
    unlinkedSummary.monthlySchedules[1].signal === "warning" &&
    unlinkedSummary.signal === "warning" &&
    unlinkedSummary.shortageAmount === 15_000,
  "世帯全体フォールバックでも月毎累積残高判定が正しく機能する"
);

// =========================================================
// 4. 複数クレジットカードの独立集計 & overallSignal
// =========================================================
console.log("\n--- 4. Multiple Cards Independent Comparison & overallSignal ---");

const card1 = makeCard({ id: "pm_c1", name: "楽天カード", sourceAccountId: "acc_bank_1" });
const card2 = makeCard({ id: "pm_c2", name: "三井住友カード", sourceAccountId: "acc_bank_2" });
const inactiveCard = makeCard({ id: "pm_c_off", name: "解約カード", sourceAccountId: "acc_bank_1", isActive: false });
const debitPm: PaymentMethodItem = {
  id: "pm_debit",
  name: "デビット",
  type: "debit_card",
  sourceAccountId: "acc_bank_1",
  withdrawalMonthOffset: 0,
  isActive: true,
};

const accBank1 = makeAccount({ id: "acc_bank_1", name: "楽天銀行", balance: 150_000, reservedAmount: 0 });
const accBank2 = makeAccount({ id: "acc_bank_2", name: "三井住友銀行", balance: 30_000, reservedAmount: 10_000 });

const allCardsRes = summarizeAllCreditCards({
  paymentMethods: [card1, card2, inactiveCard, debitPm],
  accounts: [accBank1, accBank2],
  transactions: [
    makeTx({ paymentMethodId: "pm_c1", amount: 50_000, scheduledWithdrawalDate: "2026-11-27" }),
    makeTx({ paymentMethodId: "pm_c2", amount: 25_000, scheduledWithdrawalDate: "2026-11-27" }), // bal 30k >= 25k, avail 20k < 25k -> warning
    makeTx({ paymentMethodId: "pm_c_off", amount: 999_999, scheduledWithdrawalDate: "2026-11-27" }),
  ],
  referenceDate: "2026-11-01",
});

assert(allCardsRes.cardSummaries.length === 2, "有効なクレジットカードのみ 2枚が集計される（無効・非クレカ除外）");
assert(allCardsRes.totalCardSettlements === 75_000, "全カード未精算合計が 75,000円である");
assert(
  allCardsRes.cardSummaries[0].signal === "sufficient" &&
    allCardsRes.cardSummaries[1].signal === "warning",
  "各カードが異なる引き落とし元口座残高に対して独立して判定される"
);
assert(allCardsRes.overallSignal === "warning", "overallSignal は全カードの最悪シグナル (warning) になる");

// 一方のカードが shortage の場合は overallSignal === "shortage"
const allCardsShortage = summarizeAllCreditCards({
  paymentMethods: [card1, card2],
  accounts: [accBank1, accBank2],
  transactions: [
    makeTx({ paymentMethodId: "pm_c1", amount: 50_000, scheduledWithdrawalDate: "2026-11-27" }),
    makeTx({ paymentMethodId: "pm_c2", amount: 40_000, scheduledWithdrawalDate: "2026-11-27" }), // bal 30k < 40k -> shortage
  ],
  referenceDate: "2026-11-01",
});
assert(
  allCardsShortage.overallSignal === "shortage" && allCardsShortage.cardSummaries[0].signal === "sufficient",
  "カード2が shortage でもカード1は sufficient のまま独立判定され overallSignal が shortage になる"
);

// =========================================================
// 5. scheduledWithdrawalDate 未設定時のフォールバック算出
// =========================================================
console.log("\n--- 5. Fallback Withdrawal Date Resolution ---");

const pm15Close10Pay = makeCard({
  closingDay: 15,
  withdrawalDay: 10,
  withdrawalMonthOffset: 1,
});
const beforeCloseDate = resolveTransactionWithdrawalDate(
  { date: "2026-10-15", scheduledWithdrawalDate: undefined },
  pm15Close10Pay
);
const afterCloseDate = resolveTransactionWithdrawalDate(
  { date: "2026-10-16", scheduledWithdrawalDate: "" },
  pm15Close10Pay
);
const explicitDate = resolveTransactionWithdrawalDate(
  { date: "2026-10-16", scheduledWithdrawalDate: "2026-12-25" },
  pm15Close10Pay
);

assert(beforeCloseDate === "2026-11-10", "15日締め翌月10日払いで 10/15 利用（未設定）は 2026-11-10 に算出される");
assert(afterCloseDate === "2026-12-10", "15日締め翌月10日払いで 10/16 利用（空文字）は翌々月 2026-12-10 に算出される");
assert(explicitDate === "2026-12-25", "scheduledWithdrawalDate 指定時はフォールバックせず設定値が優先される");

const fallbackGrouped = summarizeCreditCardSettlement({
  paymentMethod: pm15Close10Pay,
  accounts: [makeAccount({ balance: 100_000, reservedAmount: 0 })],
  transactions: [
    makeTx({ paymentMethodId: pm15Close10Pay.id, date: "2026-10-15", amount: 12_000, scheduledWithdrawalDate: undefined }),
    makeTx({ paymentMethodId: pm15Close10Pay.id, date: "2026-10-16", amount: 18_000, scheduledWithdrawalDate: undefined }),
  ],
  referenceDate: "2026-11-01",
});
assert(
  fallbackGrouped.monthlySchedules.length === 2 &&
    fallbackGrouped.monthlySchedules[0].withdrawalDate === "2026-11-10" &&
    fallbackGrouped.monthlySchedules[0].amount === 12_000 &&
    fallbackGrouped.monthlySchedules[1].withdrawalDate === "2026-12-10" &&
    fallbackGrouped.monthlySchedules[1].amount === 18_000,
  "scheduledWithdrawalDate 未設定明細もフォールバック算出日ベースで月毎グルーピングされる"
);

// =========================================================
// 6. DashboardTab.tsx 静的コード検査 (LF正規化)
// =========================================================
console.log("\n--- 6. DashboardTab Integration Static Checks ---");

const dashboardPath = path.resolve(process.cwd(), "src/components/DashboardTab.tsx");
const dashboardSrc = fs.readFileSync(dashboardPath, "utf-8").replace(/\r\n/g, "\n");

assert(
  dashboardSrc.includes('from "@/lib/credit-card-helpers"') &&
    dashboardSrc.includes("summarizeAllCreditCards("),
  "DashboardTab.tsx が credit-card-helpers の summarizeAllCreditCards を利用している"
);
assert(
  dashboardSrc.includes("activeCardSummary.monthlySchedules") &&
    dashboardSrc.includes("schedule.yearMonth") &&
    dashboardSrc.includes("schedule.isNearestMonth"),
  "DashboardTab.tsx が monthlySchedules の各月予定・直近月バッジを描画している"
);

console.log("\n=================================================");
console.log("🎉 すべてのクレジットカード月毎スケジュール単体テストに合格しました！");
console.log("=================================================");
