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

  // 月末・小の月丸め判定 (29〜31日指定時はその月の末日に丸める)
  const lastDayOfTxMonth = new Date(txYear, txMonth + 1, 0).getDate();
  const effectiveClosingDay =
    closingDay === 99 ? lastDayOfTxMonth : Math.min(closingDay, lastDayOfTxMonth);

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

// =========================================================================
// クレジットカード締め日・引き落とし日 バリデーション・選択肢・表記ヘルパー
// (要件 8, 10 / API 2.2, 2.3 / UI仕様 5.3)
// =========================================================================

export const CREDIT_CARD_END_OF_MONTH = 99;
export const CREDIT_CARD_MIN_DAY = 1;
export const CREDIT_CARD_MAX_DAY = 31;

export type CreditCardMonthOffset = 0 | 1 | 2;

export interface CreditCardOption<T extends number = number> {
  value: T;
  label: string;
}

/** 締め日プリセット選択肢（登録・編集モーダル共通） */
export const CREDIT_CARD_CLOSING_DAY_OPTIONS: ReadonlyArray<CreditCardOption> = [
  { value: 99, label: "月末" },
  { value: 10, label: "10日" },
  { value: 15, label: "15日" },
  { value: 20, label: "20日" },
];

/** 引き落とし日プリセット選択肢（登録・編集モーダル共通） */
export const CREDIT_CARD_WITHDRAWAL_DAY_OPTIONS: ReadonlyArray<CreditCardOption> = [
  { value: 27, label: "27日" },
  { value: 10, label: "10日" },
  { value: 26, label: "26日" },
  { value: 4, label: "4日" },
  { value: 99, label: "月末" },
];

/** 引き落とし月オフセット選択肢（登録・編集モーダル共通） */
export const CREDIT_CARD_MONTH_OFFSET_OPTIONS: ReadonlyArray<
  CreditCardOption<CreditCardMonthOffset>
> = [
  { value: 1, label: "翌月" },
  { value: 2, label: "翌々月" },
  { value: 0, label: "当月" },
];

function parseStrictNonNegativeInt(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) ? num : null;
  }
  return null;
}

/**
 * クレジットカードの締め日・引き落とし日を厳格に検証・パースする。
 * 1〜31 の整数、または 99（月末）のみ許容し、それ以外は null を返す。
 */
export function parseValidCreditCardDay(value: unknown): number | null {
  const num = parseStrictNonNegativeInt(value);
  if (num === null) return null;
  if (
    (num >= CREDIT_CARD_MIN_DAY && num <= CREDIT_CARD_MAX_DAY) ||
    num === CREDIT_CARD_END_OF_MONTH
  ) {
    return num;
  }
  return null;
}

/**
 * クレジットカードの引き落とし月オフセットを厳格に検証・パースする。
 * 0（当月） / 1（翌月） / 2（翌々月）の整数のみ許容し、それ以外は null を返す。
 */
export function parseValidWithdrawalMonthOffset(
  value: unknown
): CreditCardMonthOffset | null {
  const num = parseStrictNonNegativeInt(value);
  if (num === 0 || num === 1 || num === 2) {
    return num;
  }
  return null;
}

/**
 * クレジットカードの締め日・引き落とし日をUI表示用文字列にフォーマットする。
 * 99 -> "月末"（カスタマイズ可）、1〜31 -> "◯日"（dayUnitカスタマイズ可）、それ以外 -> ""
 */
export function formatCreditCardDay(
  day?: number | null,
  endOfMonthLabel: string = "月末",
  dayUnit: string = "日"
): string {
  if (day === CREDIT_CARD_END_OF_MONTH) {
    return endOfMonthLabel;
  }
  if (
    typeof day === "number" &&
    Number.isInteger(day) &&
    day >= CREDIT_CARD_MIN_DAY &&
    day <= CREDIT_CARD_MAX_DAY
  ) {
    return `${day}${dayUnit}`;
  }
  return "";
}

/**
 * クレジットカードの引き落とし月オフセットをUI表示用文字列にフォーマットする。
 * 0 -> "当月", 1 -> "翌月", 2 -> "翌々月"（未指定・その他は "翌月"）
 */
export function formatWithdrawalMonthOffset(offset?: number | null): string {
  switch (offset) {
    case 0:
      return "当月";
    case 2:
      return "翌々月";
    case 1:
    default:
      return "翌月";
  }
}



