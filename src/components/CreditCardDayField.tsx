"use client";

import React, { useState, useEffect } from "react";
import {
  CREDIT_CARD_MAX_DAY,
  CREDIT_CARD_MIN_DAY,
  CreditCardOption,
} from "@/lib/utils";

export const CUSTOM_DAY_OPTION_VALUE = "custom";

/**
 * 文字列値がプリセット選択肢のいずれかに一致するか判定する。
 */
export function isPresetCreditCardDay(
  value: string,
  options: ReadonlyArray<CreditCardOption>
): boolean {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return false;
  const num = Number(trimmed);
  return options.some((opt) => opt.value === num);
}

/**
 * 「自由入力」欄の入力値を厳格に検証する（1〜31 の整数のみ許容）。
 * ※ 99（月末）はプリセット選択肢「月末」から選ぶ仕様のため自由入力ではエラーとする。
 */
export function validateCustomCreditCardDay(
  value: string,
  label: string
): string | null {
  const trimmed = value.trim();
  if (trimmed === "") {
    return `${label}は1〜31の整数で入力してください。`;
  }
  if (!/^\d+$/.test(trimmed)) {
    return `${label}は1〜31の整数で入力してください。`;
  }
  const num = Number(trimmed);
  if (
    !Number.isSafeInteger(num) ||
    num < CREDIT_CARD_MIN_DAY ||
    num > CREDIT_CARD_MAX_DAY
  ) {
    return `${label}は1〜31の整数で入力してください。`;
  }
  return null;
}

export interface CreditCardDayFieldProps {
  /** フィールドラベル（例: 締め日 / 引き落とし日） */
  label: string;
  /** 現在の値（文字列: "99", "15", "25", "" 等） */
  value: string;
  /** 値変更コールバック */
  onChange: (value: string) => void;
  /** プルダウンに表示するプリセット選択肢 */
  options: ReadonlyArray<CreditCardOption>;
  /** 自由入力モードの外部制御（指定時は controlled 動作） */
  isCustomMode?: boolean;
  /** 自由入力モード変更コールバック */
  onCustomModeChange?: (isCustom: boolean) => void;
  /** モーダル開閉や編集対象切替時に初期モードを再判定するためのキー */
  resetKey?: string | number;
  /** 自由入力オプションの表示ラベル */
  customOptionLabel?: string;
  /** 単位表記 */
  dayUnitLabel?: string;
  /** バリデーションエラー有無（赤枠強調用） */
  hasError?: boolean;
  /** 入力要素の id 接頭辞 */
  idPrefix?: string;
}

/**
 * クレジットカードの締め日・引き落とし日用のハイブリッド入力フィールド。
 * - プリセット選択肢（よく使う日＋月末）と「自由入力」をプルダウンで切替
 * - 初期値がプリセット外の場合は自動的に「自由入力」モードで開く
 * - 「自由入力」モード中にプリセット一致の数値を入力しても入力中はモードを維持する
 */
export function CreditCardDayField({
  label,
  value,
  onChange,
  options,
  isCustomMode: controlledCustomMode,
  onCustomModeChange,
  resetKey,
  customOptionLabel = "自由入力",
  dayUnitLabel = "日",
  hasError = false,
  idPrefix,
}: CreditCardDayFieldProps) {
  const isControlled = controlledCustomMode !== undefined;
  const [internalCustomMode, setInternalCustomMode] = useState<boolean>(
    () => value.trim() !== "" && !isPresetCreditCardDay(value, options)
  );

  // 非制御モード時、resetKey が変わったときのみ現在の value から初期モードを再評価する
  // （入力中の value 変化では自由入力モードを維持する）
  useEffect(() => {
    if (!isControlled) {
      setInternalCustomMode(
        value.trim() !== "" && !isPresetCreditCardDay(value, options)
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey, isControlled]);

  const isCustom = isControlled ? controlledCustomMode : internalCustomMode;

  const setCustomMode = (next: boolean) => {
    if (!isControlled) {
      setInternalCustomMode(next);
    }
    onCustomModeChange?.(next);
  };

  const selectValue = isCustom
    ? CUSTOM_DAY_OPTION_VALUE
    : isPresetCreditCardDay(value, options)
    ? String(Number(value.trim()))
    : CUSTOM_DAY_OPTION_VALUE;

  const handleSelectChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const selected = e.target.value;
    if (selected === CUSTOM_DAY_OPTION_VALUE) {
      setCustomMode(true);
      // 月末 (99) や範囲外値から自由入力へ切り替えた場合は空欄にして 1〜31 の入力を促す
      const trimmed = value.trim();
      const num = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
      if (
        !Number.isInteger(num) ||
        num < CREDIT_CARD_MIN_DAY ||
        num > CREDIT_CARD_MAX_DAY
      ) {
        onChange("");
      }
      return;
    }

    setCustomMode(false);
    onChange(selected);
  };

  const handleCustomInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    // 自由入力モードを維持したまま生文字列を親へ反映する（小数・0・32等も入力して明確に検証エラーを表示可能にする）
    onChange(e.target.value);
  };

  const selectId = idPrefix ? `${idPrefix}-select` : undefined;
  const inputId = idPrefix ? `${idPrefix}-custom-input` : undefined;

  return (
    <div className="min-w-0">
      <label
        htmlFor={selectId}
        className="block text-[10px] font-bold text-content-muted mb-1"
      >
        {label}
      </label>
      <select
        id={selectId}
        aria-label={label}
        value={selectValue}
        onChange={handleSelectChange}
        className={`w-full px-2 py-1.5 bg-app-surface border rounded text-xs text-content-main cursor-pointer focus:border-primary outline-none ${
          hasError && !isCustom ? "border-danger" : "border-border"
        }`}
      >
        {options.map((opt) => (
          <option key={opt.value} value={String(opt.value)}>
            {opt.label}
          </option>
        ))}
        <option value={CUSTOM_DAY_OPTION_VALUE}>{customOptionLabel}</option>
      </select>

      {isCustom && (
        <div className="mt-1.5 flex items-center gap-1">
          <input
            id={inputId}
            type="number"
            inputMode="numeric"
            min={CREDIT_CARD_MIN_DAY}
            max={CREDIT_CARD_MAX_DAY}
            step={1}
            placeholder="1〜31"
            aria-label={`${label}（自由入力）`}
            aria-invalid={hasError}
            value={value}
            onChange={handleCustomInputChange}
            className={`w-full min-w-0 px-2 py-1 bg-app-surface border rounded text-xs font-medium text-content-main focus:border-primary outline-none ${
              hasError ? "border-danger focus:border-danger" : "border-border"
            }`}
          />
          {dayUnitLabel && (
            <span className="text-[11px] font-bold text-content-muted shrink-0">
              {dayUnitLabel}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
