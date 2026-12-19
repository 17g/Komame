"use client";

import React, { useState, useEffect } from "react";
import { PaymentMethodItem, AccountItem } from "@/types";
import {
  CREDIT_CARD_CLOSING_DAY_OPTIONS,
  CREDIT_CARD_MONTH_OFFSET_OPTIONS,
  CREDIT_CARD_WITHDRAWAL_DAY_OPTIONS,
  EditablePaymentMethodType,
  normalizePaymentMethodType,
  PAYMENT_METHOD_TYPE_OPTIONS,
  parseValidCreditCardDay,
  parseValidWithdrawalMonthOffset,
} from "@/lib/utils";
import { X, Check, Trash2, CreditCard } from "lucide-react";
import { HelpTooltip } from "./HelpTooltip";
import {
  CreditCardDayField,
  isPresetCreditCardDay,
  validateCustomCreditCardDay,
} from "./CreditCardDayField";

interface EditPaymentMethodModalProps {
  paymentMethod: PaymentMethodItem | null;
  accounts: AccountItem[];
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (msg: string) => void;
}

export function EditPaymentMethodModal({
  paymentMethod,
  accounts,
  isOpen,
  onClose,
  onSuccess,
}: EditPaymentMethodModalProps) {
  const [name, setName] = useState("");
  const [type, setType] = useState<EditablePaymentMethodType>("credit_card");
  const [sourceAccountId, setSourceAccountId] = useState("");
  const [closingDay, setClosingDay] = useState("99");
  const [withdrawalDay, setWithdrawalDay] = useState("27");
  const [withdrawalMonthOffset, setWithdrawalMonthOffset] = useState("1");
  const [isClosingDayCustom, setIsClosingDayCustom] = useState(false);
  const [isWithdrawalDayCustom, setIsWithdrawalDayCustom] = useState(false);
  const [closingDayError, setClosingDayError] = useState(false);
  const [withdrawalDayError, setWithdrawalDayError] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    if (isOpen && paymentMethod) {
      const nextClosing = paymentMethod.closingDay ? String(paymentMethod.closingDay) : "99";
      const nextWithdrawal = paymentMethod.withdrawalDay ? String(paymentMethod.withdrawalDay) : "27";
      const nextOffset =
        paymentMethod.withdrawalMonthOffset !== undefined &&
        paymentMethod.withdrawalMonthOffset !== null
          ? String(paymentMethod.withdrawalMonthOffset)
          : "1";

      setName(paymentMethod.name || "");
      setType(normalizePaymentMethodType(paymentMethod.type));
      setSourceAccountId(paymentMethod.sourceAccountId || accounts[0]?.id || "");
      setClosingDay(nextClosing);
      setWithdrawalDay(nextWithdrawal);
      setWithdrawalMonthOffset(nextOffset);
      setIsClosingDayCustom(
        !isPresetCreditCardDay(nextClosing, CREDIT_CARD_CLOSING_DAY_OPTIONS)
      );
      setIsWithdrawalDayCustom(
        !isPresetCreditCardDay(nextWithdrawal, CREDIT_CARD_WITHDRAWAL_DAY_OPTIONS)
      );
      setClosingDayError(false);
      setWithdrawalDayError(false);
      setFormError(null);
    }
  }, [isOpen, paymentMethod, accounts]);

  const handleTypeChange = (nextType: EditablePaymentMethodType) => {
    setType(nextType);
    setFormError(null);
    setClosingDayError(false);
    setWithdrawalDayError(false);
    const currentAcc = accounts.find((a) => a.id === sourceAccountId);
    const isAllowed = (accType: AccountItem["type"]) => {
      if (nextType === "cash") return accType === "cash";
      if (nextType === "qr_code") return accType === "bank" || accType === "prepaid_wallet";
      return accType === "bank";
    };
    if (!currentAcc || !isAllowed(currentAcc.type)) {
      const fallbackAcc = accounts.find((a) => isAllowed(a.type));
      if (fallbackAcc) {
        setSourceAccountId(fallbackAcc.id);
      }
    }
  };

  if (!isOpen || !paymentMethod) return null;

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setClosingDayError(false);
    setWithdrawalDayError(false);

    if (!name.trim()) {
      setFormError("決済手段名を入力してください。");
      return;
    }

    let validClosingDay: number | null = null;
    let validWithdrawalDay: number | null = null;
    let validMonthOffset = 1;

    if (type === "credit_card") {
      if (isClosingDayCustom) {
        const err = validateCustomCreditCardDay(closingDay, "締め日");
        if (err) {
          setClosingDayError(true);
          setFormError(err);
          return;
        }
      }
      const parsedClosing = parseValidCreditCardDay(closingDay);
      if (parsedClosing === null) {
        setClosingDayError(true);
        setFormError("締め日は1〜31の整数、または月末を選択してください。");
        return;
      }

      if (isWithdrawalDayCustom) {
        const err = validateCustomCreditCardDay(withdrawalDay, "引き落とし日");
        if (err) {
          setWithdrawalDayError(true);
          setFormError(err);
          return;
        }
      }
      const parsedWithdrawal = parseValidCreditCardDay(withdrawalDay);
      if (parsedWithdrawal === null) {
        setWithdrawalDayError(true);
        setFormError("引き落とし日は1〜31の整数、または月末を選択してください。");
        return;
      }

      const parsedOffset = parseValidWithdrawalMonthOffset(withdrawalMonthOffset);
      if (parsedOffset === null) {
        setFormError("引き落とし月を選択してください。");
        return;
      }

      validClosingDay = parsedClosing;
      validWithdrawalDay = parsedWithdrawal;
      validMonthOffset = parsedOffset;
    }

    setIsSubmitting(true);

    try {
      const res = await fetch("/api/accounts", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          actionType: "payment_method",
          id: paymentMethod.id,
          name: name.trim(),
          type,
          sourceAccountId,
          closingDay: type === "credit_card" ? validClosingDay : null,
          withdrawalDay: type === "credit_card" ? validWithdrawalDay : null,
          withdrawalMonthOffset: type === "credit_card" ? validMonthOffset : 0,
        }),
      });

      const data = await res.json();
      if (res.ok) {
        onSuccess(data.message || "✓ 決済手段を更新しました！");
        onClose();
      } else {
        setFormError(data.error || "更新に失敗しました。");
      }
    } catch {
      setFormError("通信エラーが発生しました。");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!confirm(`決済手段「${paymentMethod.name}」を削除しますか？\n（過去の利用明細は保持されますが、新規登録の選択肢から除外されます）`)) {
      return;
    }

    setIsDeleting(true);
    try {
      const res = await fetch(`/api/accounts?id=${paymentMethod.id}&actionType=payment_method`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (res.ok) {
        onSuccess("🗑️ 決済手段を削除しました。");
        onClose();
      } else {
        onSuccess(data.error || "削除に失敗しました。");
      }
    } catch {
      onSuccess("削除処理中にエラーが発生しました。");
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="fixed inset-0" onClick={onClose} />
      <div className="relative z-10 bg-app-surface border border-border rounded-2xl max-w-md w-full p-6 shadow-2xl animate-in fade-in zoom-in-95 duration-200">
        <div className="flex items-center justify-between mb-4 pb-3 border-b border-border">
          <div className="flex items-center gap-2 font-bold text-base text-content-main">
            <CreditCard className="w-5 h-5 text-primary" />
            <span>決済手段の編集</span>
          </div>
          <button onClick={onClose} className="text-content-muted hover:text-content-main p-1 rounded-lg hover:bg-app-subtle cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleUpdate} noValidate className="space-y-3.5">
          {formError && (
            <div
              role="alert"
              className="px-3 py-2 rounded-lg bg-danger-light border border-danger/30 text-danger text-xs font-medium"
            >
              {formError}
            </div>
          )}
          <div>
            <label className="block text-xs font-bold text-content-muted mb-1 flex items-center gap-1">
              <span>決済手段名</span>
              <HelpTooltip text="クレジットカード名、コード決済名などを入力します。" />
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 bg-app-subtle border border-border rounded-lg text-xs font-medium focus:border-primary outline-none text-content-main"
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-bold text-content-muted mb-1">種別</label>
              <select
                value={type}
                onChange={(e) => handleTypeChange(normalizePaymentMethodType(e.target.value))}
                className="w-full px-3 py-2 bg-app-subtle border border-border rounded-lg text-xs font-medium focus:border-primary outline-none text-content-main cursor-pointer"
              >
                {PAYMENT_METHOD_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-content-muted mb-1 flex items-center gap-1">
                <span>引き落とし元口座</span>
                <HelpTooltip text="この決済手段の利用時に資金が引き落とされる銀行または現金口座を選択します。" />
              </label>
              <select
                value={sourceAccountId}
                onChange={(e) => setSourceAccountId(e.target.value)}
                className="w-full px-3 py-2 bg-app-subtle border border-border rounded-lg text-xs font-medium focus:border-primary outline-none text-content-main cursor-pointer"
              >
                {accounts.map((a) => {
                  let isDisabled = false;
                  let hint = "";

                  if (type === "cash") {
                    isDisabled = a.type !== "cash";
                    if (isDisabled) hint = "(手元現金のみ選択可)";
                  } else if (type === "qr_code") {
                    isDisabled = a.type !== "bank" && a.type !== "prepaid_wallet";
                    if (isDisabled) hint = "(銀行/Pay残高のみ選択可)";
                  } else if (type === "credit_card" || type === "debit_card") {
                    isDisabled = a.type !== "bank";
                    if (isDisabled) hint = "(銀行口座のみ選択可)";
                  }

                  return (
                    <option
                      key={a.id}
                      value={a.id}
                      disabled={isDisabled}
                      className={isDisabled ? "text-zinc-400 bg-zinc-100 dark:bg-zinc-800" : ""}
                    >
                      {a.icon || "🏦"} {a.name} {hint}
                    </option>
                  );
                })}
              </select>
            </div>
          </div>

          {type === "credit_card" && (
            <div className="p-3 bg-app-subtle rounded-xl space-y-2.5 border border-border">
              <div className="text-[11px] font-bold text-primary flex items-center gap-1">
                <span>💳 クレジットカード決済日設定</span>
                <HelpTooltip text="毎月の締め日と引き落とし日を設定すると、利用明細の引き落とし予定日が自動計算されます。29〜31日を指定した場合、2月など該当日のない小の月ではその月の末日として計算されます。" />
              </div>
              <div className="grid grid-cols-3 gap-2 items-start">
                <CreditCardDayField
                  idPrefix="edit-pm-closing-day"
                  label="締め日"
                  value={closingDay}
                  onChange={(val) => {
                    setClosingDay(val);
                    setClosingDayError(false);
                    setFormError(null);
                  }}
                  options={CREDIT_CARD_CLOSING_DAY_OPTIONS}
                  isCustomMode={isClosingDayCustom}
                  onCustomModeChange={(isCustom) => {
                    setIsClosingDayCustom(isCustom);
                    setClosingDayError(false);
                    setFormError(null);
                  }}
                  hasError={closingDayError}
                />

                <div className="min-w-0">
                  <label className="block text-[10px] font-bold text-content-muted mb-1">引き落とし月</label>
                  <select
                    value={withdrawalMonthOffset}
                    onChange={(e) => setWithdrawalMonthOffset(e.target.value)}
                    className="w-full px-2 py-1.5 bg-app-surface border border-border rounded text-xs text-content-main cursor-pointer focus:border-primary outline-none"
                  >
                    {CREDIT_CARD_MONTH_OFFSET_OPTIONS.map((opt) => (
                      <option key={opt.value} value={String(opt.value)}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <CreditCardDayField
                  idPrefix="edit-pm-withdrawal-day"
                  label="引き落とし日"
                  value={withdrawalDay}
                  onChange={(val) => {
                    setWithdrawalDay(val);
                    setWithdrawalDayError(false);
                    setFormError(null);
                  }}
                  options={CREDIT_CARD_WITHDRAWAL_DAY_OPTIONS}
                  isCustomMode={isWithdrawalDayCustom}
                  onCustomModeChange={(isCustom) => {
                    setIsWithdrawalDayCustom(isCustom);
                    setWithdrawalDayError(false);
                    setFormError(null);
                  }}
                  hasError={withdrawalDayError}
                />
              </div>
              <p className="text-[10px] text-content-subtle leading-relaxed">
                ※29〜31日を指定した場合、2月など該当日のない小の月ではその月の末日として計算されます。
              </p>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-3 border-t border-border mt-4">
            <button
              type="button"
              disabled={isDeleting || isSubmitting}
              onClick={handleDelete}
              className="py-2.5 px-3 bg-danger-light text-danger border border-danger/20 rounded-xl text-xs font-bold hover:bg-danger/20 transition-colors flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>削除</span>
            </button>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                className="py-2.5 px-4 bg-app-subtle border border-border text-content-muted text-xs font-bold rounded-xl hover:bg-border/50 transition-colors cursor-pointer"
              >
                キャンセル
              </button>
              <button
                type="submit"
                disabled={isSubmitting || isDeleting}
                className="py-2.5 px-5 bg-primary text-white text-xs font-bold rounded-xl hover:bg-primary-hover shadow-sm flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Check className="w-4 h-4" />
                <span>{isSubmitting ? "更新中..." : "更新する"}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
