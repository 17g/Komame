import { calculateWithdrawalDate, getPaymentMethodTypeLabel } from "@/lib/utils";
import type {
  AccountItem,
  AccountLedgerAccountInfo,
  AccountLedgerDirection,
  AccountLedgerFlowType,
  AccountLedgerItemDetail,
  AccountLedgerResponse,
  AccountLedgerRow,
  AccountLedgerSummary,
  PaymentMethodItem,
} from "@/types";

/**
 * 口座・ウォレット別出納（通帳ビュー）集計・グルーピング・残高逆算ヘルパー (要件 12 / API 2.5)
 */

export interface LedgerAccountInput {
  id: string;
  name: string;
  type: AccountItem["type"] | string;
  balance: number;
  icon?: string | null;
  color?: string | null;
  sortOrder?: number;
  isActive?: boolean;
  reservedAmount?: number;
  availableBalance?: number;
}

export interface LedgerPaymentMethodInput {
  id: string;
  name: string;
  type: PaymentMethodItem["type"] | string;
  sourceAccountId?: string | null;
  closingDay?: number | null;
  withdrawalDay?: number | null;
  withdrawalMonthOffset?: number | null;
  isActive?: boolean;
}

export interface LedgerCategoryInput {
  id: string;
  name: string;
  icon?: string | null;
  color?: string | null;
}

export interface LedgerTransactionInput {
  id: string;
  type: "expense" | "income" | "transfer" | string;
  date: string;
  amount: number;
  categoryId?: string | null;
  categoryName?: string | null;
  categoryIcon?: string | null;
  categoryColor?: string | null;
  paymentMethodId?: string | null;
  fromAccountId?: string | null;
  toAccountId?: string | null;
  shopName?: string | null;
  note?: string | null;
  isSettled: boolean;
  scheduledWithdrawalDate?: string | null;
  parentTransactionId?: string | null;
  recurringTemplateId?: string | null;
  deletedAt?: Date | string | null;
  createdAt?: Date | string | null;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const YEAR_MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

/**
 * YYYY-MM 形式の年月文字列を検証する
 */
export function isValidYearMonth(value: string): boolean {
  return YEAR_MONTH_RE.test(value.trim());
}

/**
 * JST (UTC+9) 基準の現在の年月 (YYYY-MM) を返す
 */
export function getCurrentJstYearMonth(now: Date = new Date()): string {
  const jstMs = now.getTime() + 9 * 60 * 60 * 1000;
  const jst = new Date(jstMs);
  const year = jst.getUTCFullYear();
  const month = String(jst.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/**
 * YYYY-MM に月オフセット（例: -1, +1）を加減算した YYYY-MM を返す
 */
export function shiftYearMonth(yearMonth: string, offsetMonths: number): string {
  const match = YEAR_MONTH_RE.exec(yearMonth.trim());
  if (!match) {
    throw new Error(`Invalid yearMonth: ${yearMonth}`);
  }
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const d = new Date(Date.UTC(year, monthIndex + offsetMonths, 1));
  const nextYear = d.getUTCFullYear();
  const nextMonth = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${nextYear}-${nextMonth}`;
}

/**
 * 現金・QR決済で引き落とし元口座が未設定の場合に使用するデフォルト口座を特定する。
 * アクティブ口座を sortOrder 昇順で優先し、見つからない場合は非アクティブ口座もフォールバック対象とする。
 */
export function resolveDefaultFallbackAccounts(accounts: LedgerAccountInput[]): {
  defaultCashAccountId: string | null;
  defaultWalletAccountId: string | null;
} {
  const sorted = [...accounts].sort((a, b) => {
    const activeA = a.isActive === false ? 1 : 0;
    const activeB = b.isActive === false ? 1 : 0;
    if (activeA !== activeB) return activeA - activeB;
    return (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
  });

  const cashAcc = sorted.find((a) => a.type === "cash");
  const walletAcc = sorted.find((a) => a.type === "prepaid_wallet");

  return {
    defaultCashAccountId: cashAcc?.id ?? null,
    defaultWalletAccountId: walletAcc?.id ?? null,
  };
}

/**
 * 支出明細の出金元口座IDを既存会計ロジックと同一のフォールバック規則で解決する。
 * 優先順位: paymentMethod.sourceAccountId -> cash/qr_code デフォルト口座 -> tx.fromAccountId
 */
export function resolveExpenseSourceAccountId(params: {
  paymentMethod?: LedgerPaymentMethodInput | null;
  fromAccountId?: string | null;
  defaultCashAccountId: string | null;
  defaultWalletAccountId: string | null;
}): string | null {
  const { paymentMethod, fromAccountId, defaultCashAccountId, defaultWalletAccountId } = params;

  let sourceAccountId: string | null = null;
  if (paymentMethod) {
    sourceAccountId = paymentMethod.sourceAccountId ?? null;
    if (!sourceAccountId && paymentMethod.type === "cash") {
      sourceAccountId = defaultCashAccountId;
    } else if (!sourceAccountId && paymentMethod.type === "qr_code") {
      sourceAccountId = defaultWalletAccountId;
    }
  }

  if (!sourceAccountId && fromAccountId) {
    sourceAccountId = fromAccountId;
  }

  return sourceAccountId;
}

/**
 * 明細の基準日付（effectiveDate: YYYY-MM-DD）を解決する。
 * - クレジットカード支出: scheduledWithdrawalDate（未設定時は締め日・引き落とし日・月オフセットから算出）
 * - 未精算の定例支払い予定明細: scheduledWithdrawalDate（未設定時は date）
 * - 上記以外の即時決済・収入・精算済み振替: date
 */
export function resolveTransactionEffectiveDate(
  tx: Pick<LedgerTransactionInput, "type" | "date" | "isSettled" | "scheduledWithdrawalDate">,
  paymentMethod?: Pick<
    LedgerPaymentMethodInput,
    "type" | "closingDay" | "withdrawalDay" | "withdrawalMonthOffset"
  > | null
): string {
  const scheduled = tx.scheduledWithdrawalDate?.trim();
  const hasValidScheduled = Boolean(scheduled && ISO_DATE_RE.test(scheduled));

  if (tx.type === "expense" && paymentMethod?.type === "credit_card") {
    if (hasValidScheduled && scheduled) {
      return scheduled;
    }
    return calculateWithdrawalDate(
      tx.date,
      paymentMethod.closingDay ?? 99,
      paymentMethod.withdrawalDay ?? 27,
      paymentMethod.withdrawalMonthOffset ?? 1
    );
  }

  if (!tx.isSettled && hasValidScheduled && scheduled) {
    return scheduled;
  }

  return tx.date;
}

function toTimestampMs(value: Date | string | null | undefined): number {
  if (!value) return 0;
  const d = value instanceof Date ? value : new Date(value);
  const ms = d.getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function normalizePaymentMethodTypeForLedger(
  pmType: string
): PaymentMethodItem["type"] {
  switch (pmType) {
    case "credit_card":
    case "debit_card":
    case "direct_debit":
    case "qr_code":
    case "cash":
      return pmType;
    default:
      return "cash";
  }
}

interface ExtractedLedgerEntry {
  tx: LedgerTransactionInput;
  sourceIndex: number;
  createdAtMs: number;
  effectiveDate: string;
  direction: AccountLedgerDirection;
  flowType: AccountLedgerFlowType;
  groupKey: string;
  label: string;
  subLabel: string;
  paymentMethodId: string | null;
  paymentMethodType: PaymentMethodItem["type"] | null;
  counterpartyAccountName: string | null;
  detail: AccountLedgerItemDetail;
}

interface InternalLedgerGroup {
  groupKey: string;
  effectiveDate: string;
  flowType: AccountLedgerFlowType;
  direction: AccountLedgerDirection;
  isSettled: boolean;
  label: string;
  subLabel: string;
  paymentMethodId: string | null;
  paymentMethodType: PaymentMethodItem["type"] | null;
  totalAmount: number;
  itemCount: number;
  minCreatedAtMs: number;
  minSourceIndex: number;
  entries: ExtractedLedgerEntry[];
}

function resolveGroupSubLabel(
  flowType: AccountLedgerFlowType,
  isSettled: boolean
): string {
  switch (flowType) {
    case "credit_card":
      return isSettled ? "クレジットカード引き落とし" : "クレジットカード引き落とし予定";
    case "debit_card":
    case "direct_debit":
    case "qr_code":
    case "cash": {
      const base = getPaymentMethodTypeLabel(flowType);
      return isSettled ? base : `${base}（予定）`;
    }
    case "direct_expense":
      return isSettled ? "口座直接引き落とし" : "定例支払い予定";
    case "income":
      return isSettled ? "口座入金" : "入金予定";
    case "transfer_out":
      return isSettled ? "口座間振替（出金）" : "定例振替予定（出金）";
    case "transfer_in":
      return isSettled ? "口座間振替・積立受入（入金）" : "定例振替予定（入金）";
  }
}

function buildGroupEntries(entries: ExtractedLedgerEntry[]): InternalLedgerGroup[] {
  const groupMap = new Map<string, InternalLedgerGroup>();

  for (const entry of entries) {
    const existing = groupMap.get(entry.groupKey);
    if (existing) {
      existing.totalAmount += entry.tx.amount;
      existing.itemCount += 1;
      existing.entries.push(entry);
      if (entry.createdAtMs < existing.minCreatedAtMs) {
        existing.minCreatedAtMs = entry.createdAtMs;
      }
      if (entry.sourceIndex < existing.minSourceIndex) {
        existing.minSourceIndex = entry.sourceIndex;
      }
    } else {
      groupMap.set(entry.groupKey, {
        groupKey: entry.groupKey,
        effectiveDate: entry.effectiveDate,
        flowType: entry.flowType,
        direction: entry.direction,
        isSettled: entry.tx.isSettled,
        label: entry.label,
        subLabel: entry.subLabel,
        paymentMethodId: entry.paymentMethodId,
        paymentMethodType: entry.paymentMethodType,
        totalAmount: entry.tx.amount,
        itemCount: 1,
        minCreatedAtMs: entry.createdAtMs,
        minSourceIndex: entry.sourceIndex,
        entries: [entry],
      });
    }
  }

  return Array.from(groupMap.values()).sort((a, b) => {
    const dateCmp = a.effectiveDate.localeCompare(b.effectiveDate);
    if (dateCmp !== 0) return dateCmp;
    if (a.minCreatedAtMs !== b.minCreatedAtMs) return a.minCreatedAtMs - b.minCreatedAtMs;
    if (a.minSourceIndex !== b.minSourceIndex) return a.minSourceIndex - b.minSourceIndex;
    return a.groupKey.localeCompare(b.groupKey);
  });
}

function signedGroupAmount(group: Pick<InternalLedgerGroup, "direction" | "totalAmount">): number {
  return group.direction === "in" ? group.totalAmount : -group.totalAmount;
}

/**
 * 対象口座・指定月に対する口座・ウォレット別出納（通帳ビュー）データを組み立てる純粋関数。
 *
 * - 論理削除済み明細を除外したうえで全期間の関連明細を串刺し抽出（二重計上防止）
 * - 精算済み実績行は現在残高を起点に時系列逆算して確定差引残高を算出
 * - 未精算予定行は現在残高を起点に先行予定を順次加減算して予定見込み残高を算出
 * - 指定月 (`month: YYYY-MM`) でフィルタし、基準日付昇順（銀行通帳順）で返却
 */
export function buildAccountLedger(params: {
  targetAccount: LedgerAccountInput;
  month: string;
  accounts: LedgerAccountInput[];
  paymentMethods: LedgerPaymentMethodInput[];
  categories?: LedgerCategoryInput[];
  transactions: LedgerTransactionInput[];
}): AccountLedgerResponse {
  const { targetAccount, month, accounts, paymentMethods, categories = [], transactions } = params;

  if (!isValidYearMonth(month)) {
    throw new Error(`Invalid month format: ${month}`);
  }

  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const pmMap = new Map(paymentMethods.map((pm) => [pm.id, pm]));
  const categoryMap = new Map(categories.map((c) => [c.id, c]));
  const txById = new Map(transactions.map((t) => [t.id, t]));
  const { defaultCashAccountId, defaultWalletAccountId } = resolveDefaultFallbackAccounts(accounts);

  const extractedEntries: ExtractedLedgerEntry[] = [];

  for (let idx = 0; idx < transactions.length; idx++) {
    const tx = transactions[idx];
    if (!tx || tx.deletedAt != null) {
      continue;
    }

    const pm = tx.paymentMethodId ? pmMap.get(tx.paymentMethodId) ?? null : null;
    const category = tx.categoryId ? categoryMap.get(tx.categoryId) ?? null : null;
    const effectiveDate = resolveTransactionEffectiveDate(tx, pm);
    const statusKey = tx.isSettled ? "settled" : "scheduled";
    const createdAtMs = toTimestampMs(tx.createdAt);

    let matchedDirection: AccountLedgerDirection | null = null;
    let flowType: AccountLedgerFlowType | null = null;
    let groupKey = "";
    let label = "";
    let paymentMethodId: string | null = null;
    let paymentMethodType: PaymentMethodItem["type"] | null = null;
    let counterpartyAccountName: string | null = null;

    if (tx.type === "expense") {
      const sourceAccountId = resolveExpenseSourceAccountId({
        paymentMethod: pm,
        fromAccountId: tx.fromAccountId,
        defaultCashAccountId,
        defaultWalletAccountId,
      });

      if (sourceAccountId !== targetAccount.id) {
        continue;
      }

      matchedDirection = "out";
      if (pm) {
        const normalizedType = normalizePaymentMethodTypeForLedger(pm.type);
        flowType = normalizedType;
        paymentMethodId = pm.id;
        paymentMethodType = normalizedType;
        groupKey = `${effectiveDate}|${pm.id}|${statusKey}`;
        label = pm.name;
      } else {
        flowType = "direct_expense";
        groupKey = `${effectiveDate}|direct_expense|${statusKey}`;
        label = "口座直接引き落とし";
      }
    } else if (tx.type === "income") {
      if (tx.toAccountId !== targetAccount.id) {
        continue;
      }
      matchedDirection = "in";
      flowType = "income";
      groupKey = `${effectiveDate}|income|${statusKey}`;
      label = "収入";
    } else if (tx.type === "transfer") {
      const isFrom = tx.fromAccountId === targetAccount.id;
      const isTo = tx.toAccountId === targetAccount.id;

      // 対象外、または同一口座への自己振替（残高変動なし・二重計上防止）はスキップ
      if ((!isFrom && !isTo) || (isFrom && isTo)) {
        continue;
      }

      if (isFrom) {
        matchedDirection = "out";
        flowType = "transfer_out";
        groupKey = `${effectiveDate}|transfer_out|${statusKey}`;
        label = "振替出金";
        counterpartyAccountName = tx.toAccountId
          ? accountMap.get(tx.toAccountId)?.name ?? null
          : null;
      } else {
        matchedDirection = "in";
        flowType = "transfer_in";
        groupKey = `${effectiveDate}|transfer_in|${statusKey}`;
        label = "振替入金";
        if (tx.fromAccountId) {
          counterpartyAccountName = accountMap.get(tx.fromAccountId)?.name ?? null;
        } else if (tx.parentTransactionId) {
          // 積立・投資の受入明細は親支出明細の出金元口座名または決済手段名を相手先として補完
          const parentTx = txById.get(tx.parentTransactionId);
          if (parentTx) {
            const parentPm = parentTx.paymentMethodId
              ? pmMap.get(parentTx.paymentMethodId) ?? null
              : null;
            const parentSourceId = resolveExpenseSourceAccountId({
              paymentMethod: parentPm,
              fromAccountId: parentTx.fromAccountId,
              defaultCashAccountId,
              defaultWalletAccountId,
            });
            counterpartyAccountName =
              (parentSourceId ? accountMap.get(parentSourceId)?.name : null) ??
              parentPm?.name ??
              null;
          }
        }
      }
    } else {
      continue;
    }

    if (!matchedDirection || !flowType) {
      continue;
    }

    const detailType: "expense" | "income" | "transfer" =
      tx.type === "income" ? "income" : tx.type === "transfer" ? "transfer" : "expense";

    const detail: AccountLedgerItemDetail = {
      id: tx.id,
      date: tx.date,
      effectiveDate,
      type: detailType,
      amount: tx.amount,
      shopName: tx.shopName ?? null,
      categoryName: tx.categoryName ?? category?.name ?? null,
      categoryIcon: tx.categoryIcon ?? category?.icon ?? null,
      categoryColor: tx.categoryColor ?? category?.color ?? null,
      counterpartyAccountName,
      note: tx.note ?? null,
      isSettled: tx.isSettled,
    };

    extractedEntries.push({
      tx,
      sourceIndex: idx,
      createdAtMs,
      effectiveDate,
      direction: matchedDirection,
      flowType,
      groupKey,
      label,
      subLabel: resolveGroupSubLabel(flowType, tx.isSettled),
      paymentMethodId,
      paymentMethodType,
      counterpartyAccountName,
      detail,
    });
  }

  const settledGroups = buildGroupEntries(extractedEntries.filter((e) => e.tx.isSettled));
  const scheduledGroups = buildGroupEntries(extractedEntries.filter((e) => !e.tx.isSettled));

  // 1. 実績行の取引後確定残高を現在残高から逆算
  const settledBalanceAfterMap = new Map<string, number>();
  let backwardRunningBalance = targetAccount.balance;
  for (let i = settledGroups.length - 1; i >= 0; i--) {
    const group = settledGroups[i];
    settledBalanceAfterMap.set(group.groupKey, backwardRunningBalance);
    backwardRunningBalance -= signedGroupAmount(group);
  }

  // 2. 予定行の取引後見込み残高を現在残高から順次加減算
  const scheduledBalanceAfterMap = new Map<string, number>();
  let forwardProjectedBalance = targetAccount.balance;
  for (const group of scheduledGroups) {
    forwardProjectedBalance += signedGroupAmount(group);
    scheduledBalanceAfterMap.set(group.groupKey, forwardProjectedBalance);
  }

  // 3. 指定月 (YYYY-MM) でフィルタし、通帳タイムライン（基準日付昇順、同日は実績→予定）へ整列
  const monthPrefix = `${month}-`;
  const monthSettledGroups = settledGroups.filter((g) => g.effectiveDate.startsWith(monthPrefix));
  const monthScheduledGroups = scheduledGroups.filter((g) => g.effectiveDate.startsWith(monthPrefix));

  const toSortableRow = (group: InternalLedgerGroup, isProjectedBalance: boolean) => {
    const balanceAfter = isProjectedBalance
      ? scheduledBalanceAfterMap.get(group.groupKey) ?? targetAccount.balance
      : settledBalanceAfterMap.get(group.groupKey) ?? targetAccount.balance;

    const sortedItems = [...group.entries]
      .sort((a, b) => {
        const dateCmp = a.tx.date.localeCompare(b.tx.date);
        if (dateCmp !== 0) return dateCmp;
        if (a.createdAtMs !== b.createdAtMs) return a.createdAtMs - b.createdAtMs;
        if (a.sourceIndex !== b.sourceIndex) return a.sourceIndex - b.sourceIndex;
        return a.tx.id.localeCompare(b.tx.id);
      })
      .map((entry) => entry.detail);

    const row: AccountLedgerRow = {
      groupKey: group.groupKey,
      effectiveDate: group.effectiveDate,
      flowType: group.flowType,
      direction: group.direction,
      isSettled: group.isSettled,
      label: group.label,
      subLabel: group.subLabel,
      paymentMethodId: group.paymentMethodId,
      paymentMethodType: group.paymentMethodType,
      totalAmount: group.totalAmount,
      itemCount: group.itemCount,
      balanceAfter,
      isProjectedBalance,
      items: sortedItems,
    };

    return {
      row,
      minCreatedAtMs: group.minCreatedAtMs,
      minSourceIndex: group.minSourceIndex,
    };
  };

  const rows: AccountLedgerRow[] = [
    ...monthSettledGroups.map((g) => toSortableRow(g, false)),
    ...monthScheduledGroups.map((g) => toSortableRow(g, true)),
  ]
    .sort((a, b) => {
      const dateCmp = a.row.effectiveDate.localeCompare(b.row.effectiveDate);
      if (dateCmp !== 0) return dateCmp;
      // 同日内では実績（精算済）を先、予定（未精算）を後に並べて残高推移を連続させる
      if (a.row.isSettled !== b.row.isSettled) return a.row.isSettled ? -1 : 1;
      if (a.minCreatedAtMs !== b.minCreatedAtMs) return a.minCreatedAtMs - b.minCreatedAtMs;
      if (a.minSourceIndex !== b.minSourceIndex) return a.minSourceIndex - b.minSourceIndex;
      return a.row.groupKey.localeCompare(b.row.groupKey);
    })
    .map((entry) => entry.row);

  // 4. 指定月サマリーの算出
  let settledInTotal = 0;
  let settledOutTotal = 0;
  for (const g of monthSettledGroups) {
    if (g.direction === "in") {
      settledInTotal += g.totalAmount;
    } else {
      settledOutTotal += g.totalAmount;
    }
  }

  let scheduledInTotal = 0;
  let scheduledOutTotal = 0;
  for (const g of monthScheduledGroups) {
    if (g.direction === "in") {
      scheduledInTotal += g.totalAmount;
    } else {
      scheduledOutTotal += g.totalAmount;
    }
  }

  // 対象月末時点の見込み残高:
  // (現在残高 - 対象月より後の精算済み純変動) + (対象月末までの未精算予定純変動)
  const targetMonthLimit = `${month}-99`;
  let settledAfterTargetMonthNet = 0;
  for (const g of settledGroups) {
    if (g.effectiveDate > targetMonthLimit) {
      settledAfterTargetMonthNet += signedGroupAmount(g);
    }
  }
  let scheduledUpToTargetMonthNet = 0;
  for (const g of scheduledGroups) {
    if (g.effectiveDate <= targetMonthLimit) {
      scheduledUpToTargetMonthNet += signedGroupAmount(g);
    }
  }
  const projectedEndBalance =
    targetAccount.balance - settledAfterTargetMonthNet + scheduledUpToTargetMonthNet;

  const summary: AccountLedgerSummary = {
    settledInTotal,
    settledOutTotal,
    scheduledInTotal,
    scheduledOutTotal,
    netSettled: settledInTotal - settledOutTotal,
    projectedEndBalance,
  };

  const reservedAmount = targetAccount.reservedAmount ?? 0;
  const availableBalance =
    targetAccount.availableBalance ?? targetAccount.balance - reservedAmount;

  const accountInfo: AccountLedgerAccountInfo = {
    id: targetAccount.id,
    name: targetAccount.name,
    type: targetAccount.type as AccountItem["type"],
    icon: targetAccount.icon ?? null,
    color: targetAccount.color ?? null,
    balance: targetAccount.balance,
    reservedAmount,
    availableBalance,
  };

  return {
    account: accountInfo,
    month,
    summary,
    rows,
  };
}
