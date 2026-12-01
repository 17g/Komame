import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// 通貨フォーマット (¥1,234,567)
export function formatCurrency(amount: number, symbol: string = "¥"): string {
  return `${symbol}${amount.toLocaleString("ja-JP")}`;
}

// 日付フォーマット (YYYY/MM/DD)
export function formatDate(dateStr: string | Date): string {
  const d = typeof dateStr === "string" ? new Date(dateStr) : dateStr;
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}/${mm}/${dd}`;
}

// クレジットカード引き落とし予定日の算出
export function calculateWithdrawalDate(
  txDateStr: string,
  closingDay: number = 99, // 99: 月末
  withdrawalDay: number = 27, // 27日
  monthOffset: number = 1 // 1: 翌月, 2: 翌々月
): string {
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(txDateStr.trim());
  let txYear: number;
  let txMonth: number; // 0-indexed
  let txDay: number;
  if (isoMatch) {
    txYear = Number(isoMatch[1]);
    txMonth = Number(isoMatch[2]) - 1;
    txDay = Number(isoMatch[3]);
  } else {
    const txDate = new Date(txDateStr);
    txYear = txDate.getFullYear();
    txMonth = txDate.getMonth(); // 0-indexed
    txDay = txDate.getDate();
  }

  // 月末判定
  const lastDayOfTxMonth = new Date(txYear, txMonth + 1, 0).getDate();
  const effectiveClosingDay = closingDay === 99 ? lastDayOfTxMonth : closingDay;

  // 締め日を過ぎていればさらに翌月扱い
  let targetMonthOffset = monthOffset;
  if (txDay > effectiveClosingDay) {
    targetMonthOffset += 1;
  }

  const targetDate = new Date(txYear, txMonth + targetMonthOffset, 1);
  const targetYear = targetDate.getFullYear();
  const targetMonth = targetDate.getMonth();
  const lastDayOfTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate();

  const effectiveWithdrawalDay =
    withdrawalDay === 99 ? lastDayOfTargetMonth : Math.min(withdrawalDay, lastDayOfTargetMonth);

  const resDate = new Date(targetYear, targetMonth, effectiveWithdrawalDay);
  const yyyy = String(resDate.getFullYear());
  const mm = String(resDate.getMonth() + 1).padStart(2, "0");
  const dd = String(resDate.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

// 金額・数値パラメータの境界値定数 (VULN-09)
export const MIN_AMOUNT = 1;
export const MAX_AMOUNT = 9_999_999_999;
export const MIN_BALANCE = 0;
export const MAX_BALANCE = 9_999_999_999;
export const MAX_BATCH_TRANSACTIONS = 500;
export const MAX_CSV_FILE_SIZE = 5 * 1024 * 1024; // 5MB
export const MAX_CSV_ROWS = 5000;

/**
 * 金額の境界値・整数検証 (1 <= amount <= 9,999,999,999)
 */
export function isValidAmount(value: unknown): boolean {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= MIN_AMOUNT && value <= MAX_AMOUNT;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return false;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) && num >= MIN_AMOUNT && num <= MAX_AMOUNT;
  }
  return false;
}

/**
 * 口座残高の境界値・整数検証 (0 <= balance <= 9,999,999,999)
 */
export function isValidBalance(value: unknown): boolean {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= MIN_BALANCE && value <= MAX_BALANCE;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return false;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) && num >= MIN_BALANCE && num <= MAX_BALANCE;
  }
  return false;
}

/**
 * 安全な金額整数をパースして返す。不正な場合は null
 */
export function parseValidAmount(value: unknown): number | null {
  if (isValidAmount(value)) {
    return typeof value === "number" ? value : parseInt(String(value).trim(), 10);
  }
  return null;
}

/**
 * 安全な残高整数をパースして返す。不正な場合は null
 */
export function parseValidBalance(value: unknown): number | null {
  if (isValidBalance(value)) {
    return typeof value === "number" ? value : parseInt(String(value).trim(), 10);
  }
  return null;
}

export type UnitTotalErrorCode =
  | "EMPTY_INPUT"
  | "INVALID_UNIT_PRICE"
  | "INVALID_QUANTITY"
  | "EXCEEDS_MAX_AMOUNT";

export type UnitTotalResult =
  | {
      ok: true;
      unitPrice: number;
      quantity: number;
      total: number;
    }
  | {
      ok: false;
      errorCode: UnitTotalErrorCode;
      error: string;
    };

type ParsedPositiveInt =
  | { status: "empty" }
  | { status: "invalid" }
  | { status: "overflow" }
  | { status: "ok"; value: number };

function parsePositiveIntegerInput(value: unknown): ParsedPositiveInt {
  if (value === null || value === undefined) {
    return { status: "empty" };
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1) {
      return { status: "invalid" };
    }
    if (!Number.isSafeInteger(value) || value > MAX_AMOUNT) {
      return { status: "overflow" };
    }
    return { status: "ok", value };
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") {
      return { status: "empty" };
    }
    if (!/^\d+$/.test(trimmed)) {
      return { status: "invalid" };
    }
    const big = BigInt(trimmed);
    if (big < BigInt(1)) {
      return { status: "invalid" };
    }
    if (big > BigInt(MAX_AMOUNT)) {
      return { status: "overflow" };
    }
    return { status: "ok", value: Number(big) };
  }
  return { status: "invalid" };
}

/**
 * 単価と個数から合計金額（単価 × 個数）を算出・検証する純粋関数 (要件 2-7)
 * - 単価・個数ともに正の整数（1以上）のみ許可
 * - 合計金額が 1 <= total <= MAX_AMOUNT (9,999,999,999) に収まることを保証
 */
export function calculateUnitTotal(unitPrice: unknown, quantity: unknown): UnitTotalResult {
  const parsedUnit = parsePositiveIntegerInput(unitPrice);
  const parsedQty = parsePositiveIntegerInput(quantity);

  if (parsedUnit.status === "invalid") {
    return {
      ok: false,
      errorCode: "INVALID_UNIT_PRICE",
      error: "単価は1以上の整数で入力してください。",
    };
  }
  if (parsedQty.status === "invalid") {
    return {
      ok: false,
      errorCode: "INVALID_QUANTITY",
      error: "個数は1以上の整数で入力してください。",
    };
  }
  if (parsedUnit.status === "overflow" || parsedQty.status === "overflow") {
    return {
      ok: false,
      errorCode: "EXCEEDS_MAX_AMOUNT",
      error: `計算結果が上限（${MAX_AMOUNT.toLocaleString("ja-JP")}円）を超えています。`,
    };
  }
  if (parsedUnit.status === "empty" || parsedQty.status === "empty") {
    return {
      ok: false,
      errorCode: "EMPTY_INPUT",
      error: "単価と個数を入力してください。",
    };
  }

  const totalBig = BigInt(parsedUnit.value) * BigInt(parsedQty.value);
  if (totalBig < BigInt(MIN_AMOUNT) || totalBig > BigInt(MAX_AMOUNT)) {
    return {
      ok: false,
      errorCode: "EXCEEDS_MAX_AMOUNT",
      error: `計算結果が上限（${MAX_AMOUNT.toLocaleString("ja-JP")}円）を超えています。`,
    };
  }

  return {
    ok: true,
    unitPrice: parsedUnit.value,
    quantity: parsedQty.value,
    total: Number(totalBig),
  };
}

// =========================================================================
// 決済手段種別の表示名称解決・正規化ヘルパー (要件 8, 10, 11 / UI仕様 5.1)
// =========================================================================

export type EditablePaymentMethodType = "credit_card" | "qr_code" | "debit_card" | "cash";

export const PAYMENT_METHOD_TYPE_OPTIONS: ReadonlyArray<{
  value: EditablePaymentMethodType;
  label: string;
}> = [
  { value: "credit_card", label: "クレジットカード" },
  { value: "qr_code", label: "QR・バーコード決済" },
  { value: "debit_card", label: "引落・デビットカード" },
  { value: "cash", label: "現金" },
];

/**
 * 決済手段種別のDB内部値を編集フォーム用の4種へ正規化する。
 * 既存互換の `direct_debit` は `debit_card`（引落・デビットカード）へ統一する。
 */
export function normalizePaymentMethodType(type?: string | null): EditablePaymentMethodType {
  switch (type) {
    case "credit_card":
      return "credit_card";
    case "qr_code":
      return "qr_code";
    case "debit_card":
    case "direct_debit":
      return "debit_card";
    case "cash":
      return "cash";
    default:
      return "credit_card";
  }
}

/**
 * 決済手段種別のDB内部値から統一されたUI表示名称を返す。
 */
export function getPaymentMethodTypeLabel(type?: string | null): string {
  switch (type) {
    case "credit_card":
      return "クレジットカード";
    case "qr_code":
      return "QR・バーコード決済";
    case "debit_card":
    case "direct_debit":
      return "引落・デビットカード";
    case "cash":
      return "現金";
    default:
      return "現金";
  }
}



