import { calculateWithdrawalDate } from "@/lib/utils";
import type { AccountItem, PaymentMethodItem, TransactionItem } from "@/types";

/**
 * クレジットカード月毎引き落とし予定額・累積残高ベース過不足集計ヘルパー (要件 9)
 */

export type FundingSignal = "sufficient" | "warning" | "shortage";

export interface MonthlyWithdrawalScheduleItem {
  /** 引き落とし予定年月 (YYYY-MM) */
  yearMonth: string;
  /** 引き落とし予定日 (YYYY-MM-DD) */
  withdrawalDate: string;
  /** 該当月の支払予定額合計 */
  amount: number;
  /** 該当月の未精算明細件数 */
  count: number;
  /** 累積残高ベースの3段階シグナル */
  signal: FundingSignal;
  /** 過不足額 (sufficient: 0, warning: 貯蓄枠充当必要額, shortage: 口座不足額) */
  shortageAmount: number;
  /** 該当月引き落とし前の見込み口座総残高 */
  remainingBalanceBefore: number;
  /** 該当月引き落とし前の見込み実質利用可能残高 */
  remainingAvailableBefore: number;
  /** 該当月引き落とし後の見込み口座総残高 */
  remainingBalanceAfter: number;
  /** 該当月引き落とし後の見込み実質利用可能残高 */
  remainingAvailableAfter: number;
  /** 直近の引き落とし月であるか */
  isNearestMonth: boolean;
}

export interface CreditCardSummaryItem {
  paymentMethod: PaymentMethodItem;
  unsettledCount: number;
  totalAmount: number;
  nextWithdrawalDate: string;
  diffDays: number;
  sourceAccount?: AccountItem;
  /** 引き落とし元口座の総残高 (口座未設定時は 0) */
  accountBalance: number;
  /** 引き落とし元口座の実質利用可能残高 (口座未設定時は 0) */
  accountAvailable: number;
  /** 過不足判定に使用した総残高 (口座未設定時は世帯総資産) */
  comparisonBalance: number;
  /** 過不足判定に使用した実質利用可能残高 (口座未設定時は世帯実質利用可能残高) */
  comparisonAvailable: number;
  /** 口座未設定のため世帯全体残高をフォールバック使用したか */
  isUsingHouseholdFallback: boolean;
  /** カード全体の3段階シグナル */
  signal: FundingSignal;
  /** カード全体の過不足額 */
  shortageAmount: number;
  /** 引き落とし予定月 (YYYY-MM) 昇順の月毎引き落とし予定一覧 */
  monthlySchedules: MonthlyWithdrawalScheduleItem[];
}

export interface CreditCardSettlementSummaryResult {
  cardSummaries: CreditCardSummaryItem[];
  totalCardSettlements: number;
  overallSignal: FundingSignal;
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseIsoDateParts(dateStr: string): { year: number; month: number; day: number } | null {
  const match = ISO_DATE_RE.exec(dateStr.trim());
  if (!match) return null;
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

/**
 * Date オブジェクトからローカル基準の YYYY-MM-DD 文字列を生成する
 */
export function toLocalIsoDate(date: Date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * 2つの YYYY-MM-DD 日付文字列間の日数差 (toIsoDate - fromIsoDate) を算出する
 */
export function calculateDaysDiff(fromIsoDate: string, toIsoDate: string): number {
  const from = parseIsoDateParts(fromIsoDate);
  const to = parseIsoDateParts(toIsoDate);
  if (from && to) {
    const fromUtc = Date.UTC(from.year, from.month - 1, from.day);
    const toUtc = Date.UTC(to.year, to.month - 1, to.day);
    return Math.round((toUtc - fromUtc) / (1000 * 60 * 60 * 24));
  }
  const d1 = new Date(fromIsoDate);
  const d2 = new Date(toIsoDate);
  d1.setHours(0, 0, 0, 0);
  d2.setHours(0, 0, 0, 0);
  return Math.round((d2.getTime() - d1.getTime()) / (1000 * 60 * 60 * 24));
}

/**
 * 支払予定額と口座残高（総残高・実質利用可能残高）から3段階シグナルと過不足額を算出する
 */
export function evaluateFundingStatus(
  amount: number,
  balance: number,
  available: number
): { signal: FundingSignal; shortageAmount: number } {
  if (amount <= 0) {
    return { signal: "sufficient", shortageAmount: 0 };
  }
  if (available >= amount) {
    return { signal: "sufficient", shortageAmount: 0 };
  }
  if (balance >= amount) {
    return {
      signal: "warning",
      shortageAmount: amount - Math.max(0, available),
    };
  }
  return {
    signal: "shortage",
    shortageAmount: amount - Math.max(0, balance),
  };
}

/**
 * 未精算明細の引き落とし予定日を解決する（未設定時はカードの締め日・引き落とし日からフォールバック算出）
 */
export function resolveTransactionWithdrawalDate(
  tx: Pick<TransactionItem, "date" | "scheduledWithdrawalDate">,
  pm: Pick<PaymentMethodItem, "closingDay" | "withdrawalDay" | "withdrawalMonthOffset">
): string {
  const raw = tx.scheduledWithdrawalDate?.trim();
  if (raw && ISO_DATE_RE.test(raw)) {
    return raw;
  }
  return calculateWithdrawalDate(
    tx.date,
    pm.closingDay ?? 99,
    pm.withdrawalDay ?? 27,
    pm.withdrawalMonthOffset ?? 1
  );
}

/**
 * 選択カード（単一カード）の未精算明細を月毎 (YYYY-MM) にグルーピングし、
 * 累積残高ベースの3段階シグナルと全体サマリーを算出する純粋関数
 */
export function summarizeCreditCardSettlement(params: {
  paymentMethod: PaymentMethodItem;
  transactions: TransactionItem[];
  accounts: AccountItem[];
  householdTotalAssets?: number;
  householdAvailableBalance?: number;
  referenceDate?: string;
}): CreditCardSummaryItem {
  const { paymentMethod: pm, transactions, accounts } = params;
  const referenceDate = params.referenceDate ?? toLocalIsoDate();

  const totalAssets =
    params.householdTotalAssets ?? accounts.reduce((sum, a) => sum + a.balance, 0);
  const totalReserved = accounts.reduce((sum, a) => sum + (a.reservedAmount || 0), 0);
  const householdAvailable = params.householdAvailableBalance ?? totalAssets - totalReserved;

  const cardUnsettledTxs = transactions.filter(
    (t) =>
      !t.isSettled &&
      t.type === "expense" &&
      (t.paymentMethodId === pm.id || (!t.paymentMethodId && t.paymentMethodName === pm.name))
  );

  const totalAmount = cardUnsettledTxs.reduce((sum, t) => sum + t.amount, 0);

  // 年月 (YYYY-MM) 単位でグルーピング
  const monthGroupMap = new Map<
    string,
    { yearMonth: string; withdrawalDate: string; amount: number; count: number }
  >();

  for (const tx of cardUnsettledTxs) {
    const withdrawalDate = resolveTransactionWithdrawalDate(tx, pm);
    const yearMonth = withdrawalDate.slice(0, 7);
    const existing = monthGroupMap.get(yearMonth);
    if (existing) {
      existing.amount += tx.amount;
      existing.count += 1;
      if (withdrawalDate < existing.withdrawalDate) {
        existing.withdrawalDate = withdrawalDate;
      }
    } else {
      monthGroupMap.set(yearMonth, {
        yearMonth,
        withdrawalDate,
        amount: tx.amount,
        count: 1,
      });
    }
  }

  // 引き落とし予定日の昇順（直近月から順）に整列
  const sortedGroups = Array.from(monthGroupMap.values()).sort((a, b) => {
    const dateCmp = a.withdrawalDate.localeCompare(b.withdrawalDate);
    if (dateCmp !== 0) return dateCmp;
    return a.yearMonth.localeCompare(b.yearMonth);
  });

  // 直近引き落とし予定日
  const nextWithdrawalDate =
    sortedGroups[0]?.withdrawalDate ??
    calculateWithdrawalDate(
      referenceDate,
      pm.closingDay ?? 99,
      pm.withdrawalDay ?? 27,
      pm.withdrawalMonthOffset ?? 1
    );

  const diffDays = calculateDaysDiff(referenceDate, nextWithdrawalDate);

  // 引き落とし元口座の特定（未設定時は世帯全体残高をフォールバック使用）
  const sourceAccount = accounts.find((a) => a.id === pm.sourceAccountId);
  const accountBalance = sourceAccount?.balance ?? 0;
  const accountReserved = sourceAccount?.reservedAmount ?? 0;
  const accountAvailable = sourceAccount ? accountBalance - accountReserved : 0;

  const isUsingHouseholdFallback = !sourceAccount;
  const comparisonBalance = sourceAccount ? accountBalance : totalAssets;
  const comparisonAvailable = sourceAccount ? accountAvailable : householdAvailable;

  // 全体シグナル・過不足額
  const { signal, shortageAmount } = evaluateFundingStatus(
    totalAmount,
    comparisonBalance,
    comparisonAvailable
  );

  // 直近月から累積残高を差し引きながら月毎シグナル・過不足額を算出
  let remainingBalance = comparisonBalance;
  let remainingAvailable = comparisonAvailable;

  const monthlySchedules: MonthlyWithdrawalScheduleItem[] = sortedGroups.map((group, idx) => {
    const remainingBalanceBefore = remainingBalance;
    const remainingAvailableBefore = remainingAvailable;
    const monthStatus = evaluateFundingStatus(
      group.amount,
      remainingBalanceBefore,
      remainingAvailableBefore
    );

    remainingBalance -= group.amount;
    remainingAvailable -= group.amount;

    return {
      yearMonth: group.yearMonth,
      withdrawalDate: group.withdrawalDate,
      amount: group.amount,
      count: group.count,
      signal: monthStatus.signal,
      shortageAmount: monthStatus.shortageAmount,
      remainingBalanceBefore,
      remainingAvailableBefore,
      remainingBalanceAfter: remainingBalance,
      remainingAvailableAfter: remainingAvailable,
      isNearestMonth: idx === 0,
    };
  });

  return {
    paymentMethod: pm,
    unsettledCount: cardUnsettledTxs.length,
    totalAmount,
    nextWithdrawalDate,
    diffDays,
    sourceAccount,
    accountBalance,
    accountAvailable,
    comparisonBalance,
    comparisonAvailable,
    isUsingHouseholdFallback,
    signal,
    shortageAmount,
    monthlySchedules,
  };
}

/**
 * 世帯内の有効な全クレジットカードについて、引き落とし予定・過不足集計を一括算出する純粋関数
 */
export function summarizeAllCreditCards(params: {
  paymentMethods: PaymentMethodItem[];
  transactions: TransactionItem[];
  accounts: AccountItem[];
  referenceDate?: string;
}): CreditCardSettlementSummaryResult {
  const { paymentMethods, transactions, accounts, referenceDate } = params;

  const totalAssets = accounts.reduce((sum, a) => sum + a.balance, 0);
  const totalReserved = accounts.reduce((sum, a) => sum + (a.reservedAmount || 0), 0);
  const householdAvailable = totalAssets - totalReserved;

  const creditCards = paymentMethods.filter(
    (pm) => pm.type === "credit_card" && pm.isActive
  );

  const cardSummaries = creditCards.map((pm) =>
    summarizeCreditCardSettlement({
      paymentMethod: pm,
      transactions,
      accounts,
      householdTotalAssets: totalAssets,
      householdAvailableBalance: householdAvailable,
      referenceDate,
    })
  );

  const totalCardSettlements = cardSummaries.reduce((sum, c) => sum + c.totalAmount, 0);

  const overallSignal: FundingSignal = cardSummaries.some((c) => c.signal === "shortage")
    ? "shortage"
    : cardSummaries.some((c) => c.signal === "warning")
    ? "warning"
    : "sufficient";

  return {
    cardSummaries,
    totalCardSettlements,
    overallSignal,
  };
}
