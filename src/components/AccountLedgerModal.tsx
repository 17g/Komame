"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpDown,
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  CreditCard,
  Landmark,
  Loader2,
  RefreshCw,
  Smartphone,
  Wallet,
  X,
} from "lucide-react";
import type {
  AccountItem,
  AccountLedgerFlowType,
  AccountLedgerResponse,
  AccountLedgerRow,
} from "@/types";
import { getCurrentJstYearMonth, shiftYearMonth } from "@/lib/account-ledger-helpers";
import { formatCurrency, getPaymentMethodTypeLabel } from "@/lib/utils";
import { HelpTooltip } from "./HelpTooltip";
import { useTranslation } from "@/lib/i18n";

interface AccountLedgerModalProps {
  account: AccountItem | null;
  isOpen: boolean;
  onClose: () => void;
  refreshKey?: string | number;
  onTriggerToast?: (msg: string) => void;
}

type LedgerSortOrder = "asc" | "desc";

function formatMonthLabel(yearMonth: string, language: "ja" | "en"): string {
  const parts = yearMonth.split("-");
  if (parts.length !== 2) return yearMonth;
  const [year, month] = parts;
  if (language === "ja") {
    return `${year}年${Number(month)}月`;
  }
  return `${year}-${month}`;
}

function formatPassbookDate(isoDate: string): string {
  return isoDate.replace(/-/g, "/");
}

function getFlowIcon(flowType: AccountLedgerFlowType) {
  switch (flowType) {
    case "credit_card":
    case "debit_card":
    case "direct_debit":
      return <CreditCard className="w-4 h-4 shrink-0" />;
    case "qr_code":
      return <Smartphone className="w-4 h-4 shrink-0" />;
    case "cash":
      return <Wallet className="w-4 h-4 shrink-0" />;
    case "income":
    case "transfer_in":
      return <ArrowDownLeft className="w-4 h-4 shrink-0" />;
    case "transfer_out":
      return <ArrowUpRight className="w-4 h-4 shrink-0" />;
    case "direct_expense":
    default:
      return <Landmark className="w-4 h-4 shrink-0" />;
  }
}

function resolveRowDisplayLabels(
  row: AccountLedgerRow,
  language: "ja" | "en"
): { label: string; subLabel: string } {
  if (language === "ja") {
    return { label: row.label, subLabel: row.subLabel };
  }

  let label = row.label;
  if (!row.paymentMethodId) {
    switch (row.flowType) {
      case "income":
        label = "Income";
        break;
      case "transfer_out":
        label = "Transfer Out";
        break;
      case "transfer_in":
        label = "Transfer In";
        break;
      case "direct_expense":
        label = "Direct Account Debit";
        break;
      default:
        break;
    }
  }

  let subLabel = row.subLabel;
  switch (row.flowType) {
    case "credit_card":
      subLabel = row.isSettled ? "Credit Card Withdrawal" : "Scheduled Card Withdrawal";
      break;
    case "debit_card":
    case "direct_debit":
      subLabel = row.isSettled ? "Debit / Direct Debit" : "Scheduled Debit";
      break;
    case "qr_code":
      subLabel = row.isSettled ? "QR / Barcode Payment" : "Scheduled QR Payment";
      break;
    case "cash":
      subLabel = row.isSettled ? "Cash" : "Scheduled Cash";
      break;
    case "direct_expense":
      subLabel = row.isSettled ? "Direct Account Debit" : "Scheduled Recurring Payment";
      break;
    case "income":
      subLabel = row.isSettled ? "Account Deposit" : "Scheduled Deposit";
      break;
    case "transfer_out":
      subLabel = row.isSettled ? "Account Transfer (Out)" : "Scheduled Transfer (Out)";
      break;
    case "transfer_in":
      subLabel = row.isSettled ? "Transfer / Savings Inflow" : "Scheduled Transfer (In)";
      break;
  }

  return { label, subLabel };
}

/**
 * 開いた口座専用の「口座・ウォレット別出納（通帳ビュー）」モーダルダイアログ (要件 12 / UI仕様 5.2)
 */
export function AccountLedgerModal({
  account,
  isOpen,
  onClose,
  refreshKey,
  onTriggerToast,
}: AccountLedgerModalProps) {
  const { t, language } = useTranslation();
  const lt = t.accounts.ledger;

  const currentJstMonth = useMemo(() => getCurrentJstYearMonth(), []);
  const [selectedMonth, setSelectedMonth] = useState<string>(currentJstMonth);
  const [sortOrder, setSortOrder] = useState<LedgerSortOrder>("asc");
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  const [ledger, setLedger] = useState<AccountLedgerResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [manualReloadSeq, setManualReloadSeq] = useState<number>(0);

  // 親の再レンダリングで onTriggerToast 参照が変化しても不要な再取得やエラー時ループを起こさないよう Ref 経由で保持
  const onTriggerToastRef = useRef(onTriggerToast);
  useEffect(() => {
    onTriggerToastRef.current = onTriggerToast;
  }, [onTriggerToast]);

  // ダイアログ閉時および対象口座変更時に表示月（当月）・並び順・アコーディオン展開状態を初期化
  useEffect(() => {
    if (!isOpen) {
      setSelectedMonth(getCurrentJstYearMonth());
      setSortOrder("asc");
      setExpandedKeys({});
      setErrorMessage(null);
      return;
    }
    if (!account?.id) return;
    setSelectedMonth(getCurrentJstYearMonth());
    setSortOrder("asc");
    setExpandedKeys({});
    setErrorMessage(null);
  }, [isOpen, account?.id]);

  // Escape キーでダイアログを閉じる
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  // 口座・月・更新シグナル変化時に通帳データを取得
  useEffect(() => {
    if (!isOpen || !account?.id) return;

    const controller = new AbortController();
    let active = true;

    const loadLedger = async () => {
      setIsLoading(true);
      setErrorMessage(null);
      try {
        const params = new URLSearchParams({
          accountId: account.id,
          month: selectedMonth,
        });
        const res = await fetch(`/api/accounts/ledger?${params.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await res.json().catch(() => null);
        if (!active) return;

        if (!res.ok || !data) {
          const errMsg =
            data && typeof data.error === "string" ? data.error : lt.fetchError;
          setErrorMessage(errMsg);
          onTriggerToastRef.current?.(errMsg);
          return;
        }

        setLedger(data as AccountLedgerResponse);
      } catch (err) {
        if (!active) return;
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        setErrorMessage(lt.fetchError);
      } finally {
        if (active) {
          setIsLoading(false);
        }
      }
    };

    loadLedger();

    return () => {
      active = false;
      controller.abort();
    };
  }, [isOpen, account?.id, selectedMonth, refreshKey, manualReloadSeq, lt.fetchError]);

  const handleChangeMonth = useCallback((nextMonth: string) => {
    setSelectedMonth(nextMonth);
    setExpandedKeys({});
  }, []);

  const toggleRowExpanded = useCallback((groupKey: string) => {
    setExpandedKeys((prev) => ({
      ...prev,
      [groupKey]: !prev[groupKey],
    }));
  }, []);

  const activeLedger = useMemo(() => {
    if (!ledger || !account || ledger.account.id !== account.id) return null;
    return ledger;
  }, [ledger, account]);

  const displayedRows = useMemo(() => {
    if (!activeLedger?.rows) return [];
    return sortOrder === "asc" ? activeLedger.rows : [...activeLedger.rows].reverse();
  }, [activeLedger?.rows, sortOrder]);

  if (!isOpen || !account) return null;

  const accountTypeLabel =
    lt.accountTypes[account.type] ?? lt.accountTypes.bank;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-ledger-modal-title"
    >
      {/* 背景オーバーレイクリックで閉じる */}
      <div className="fixed inset-0" onClick={onClose} aria-hidden="true" />

      <div className="relative z-10 bg-app-surface border border-border rounded-2xl shadow-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        {/* モーダルヘッダー (固定) */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-border flex items-center justify-between gap-3 shrink-0 bg-app-surface">
          <div className="flex items-center gap-3 min-w-0">
            <div className="text-2xl p-2 bg-app-subtle rounded-xl border border-border shrink-0 leading-none">
              {account.icon || "🏛️"}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2
                  id="account-ledger-modal-title"
                  className="text-sm sm:text-base font-bold text-content-main truncate"
                >
                  {account.name}
                </h2>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-app-subtle border border-border text-content-muted shrink-0">
                  {accountTypeLabel}
                </span>
              </div>
              <div className="flex items-center gap-1.5 mt-0.5 text-[11px] text-content-subtle">
                <span>{lt.modalSubtitle}</span>
                <HelpTooltip text={lt.tooltip} />
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={lt.closeModal}
            title={lt.closeModal}
            className="p-2 text-content-muted hover:text-content-main hover:bg-app-subtle rounded-xl transition-colors shrink-0 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* スクロール可能なダイアログ本体 */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 flex flex-col gap-4">
          {/* 月別ナビゲーション & 並び順トグル */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center bg-app-subtle border border-border rounded-xl p-0.5">
                <button
                  type="button"
                  onClick={() => handleChangeMonth(shiftYearMonth(selectedMonth, -1))}
                  className="px-2.5 py-1.5 text-xs font-semibold text-content-main hover:bg-app-surface rounded-lg transition-colors flex items-center gap-0.5 cursor-pointer"
                  aria-label={lt.prevMonth}
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>{lt.prevMonth}</span>
                </button>
                <span className="px-3 py-1 text-xs font-bold text-content-main font-display min-w-[96px] text-center">
                  {formatMonthLabel(selectedMonth, language)}
                </span>
                <button
                  type="button"
                  onClick={() => handleChangeMonth(shiftYearMonth(selectedMonth, 1))}
                  className="px-2.5 py-1.5 text-xs font-semibold text-content-main hover:bg-app-surface rounded-lg transition-colors flex items-center gap-0.5 cursor-pointer"
                  aria-label={lt.nextMonth}
                >
                  <span>{lt.nextMonth}</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {selectedMonth !== currentJstMonth && (
                <button
                  type="button"
                  onClick={() => handleChangeMonth(currentJstMonth)}
                  className="px-2.5 py-1.5 text-xs font-bold bg-primary-light text-primary border border-primary-border rounded-xl hover:bg-primary/20 transition-colors cursor-pointer"
                >
                  {lt.currentMonthBtn}
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setSortOrder((prev) => (prev === "asc" ? "desc" : "asc"))}
              className="px-3 py-1.5 text-xs font-semibold bg-app-subtle border border-border text-content-main hover:border-primary/50 rounded-xl transition-colors inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ArrowUpDown className="w-3.5 h-3.5 text-primary" />
              <span>{sortOrder === "asc" ? lt.sortAsc : lt.sortDesc}</span>
            </button>
          </div>

          {/* 期間サマリーバー */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-3 bg-app-subtle border border-border rounded-xl">
              <div className="text-[11px] font-semibold text-content-muted">
                {lt.summaryBalance}
              </div>
              <div className="font-display text-base font-extrabold text-content-main mt-0.5">
                {formatCurrency(activeLedger?.account.balance ?? account.balance)}
              </div>
              {(activeLedger?.account.reservedAmount ?? account.reservedAmount ?? 0) > 0 && (
                <div className="text-[10px] font-semibold text-accent mt-0.5">
                  {lt.summaryAvailable}:{" "}
                  {formatCurrency(
                    activeLedger?.account.availableBalance ?? account.availableBalance ?? 0
                  )}
                </div>
              )}
            </div>

            <div className="p-3 bg-app-subtle border border-border rounded-xl">
              <div className="text-[11px] font-semibold text-content-muted">
                {lt.summarySettledIn}
              </div>
              <div className="font-display text-base font-extrabold text-emerald-600 mt-0.5">
                +{formatCurrency(activeLedger?.summary.settledInTotal ?? 0)}
              </div>
            </div>

            <div className="p-3 bg-app-subtle border border-border rounded-xl">
              <div className="text-[11px] font-semibold text-content-muted">
                {lt.summarySettledOut}
              </div>
              <div className="font-display text-base font-extrabold text-red-600 mt-0.5">
                -{formatCurrency(activeLedger?.summary.settledOutTotal ?? 0)}
              </div>
            </div>

            <div className="p-3 bg-app-subtle border border-border rounded-xl">
              <div className="text-[11px] font-semibold text-content-muted">
                {lt.summaryScheduledOut}
              </div>
              <div className="font-display text-base font-extrabold text-amber-600 mt-0.5">
                {formatCurrency(activeLedger?.summary.scheduledOutTotal ?? 0)}
              </div>
              {(activeLedger?.summary.scheduledInTotal ?? 0) > 0 && (
                <div className="text-[10px] font-semibold text-emerald-600 mt-0.5">
                  {lt.summaryScheduledIn}: +
                  {formatCurrency(activeLedger?.summary.scheduledInTotal ?? 0)}
                </div>
              )}
            </div>
          </div>

          {/* 通帳一覧本体 */}
          {isLoading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-content-muted">
              <Loader2 className="w-4 h-4 animate-spin text-primary" />
              <span>{lt.loading}</span>
            </div>
          ) : errorMessage ? (
            <div className="p-4 bg-red-500/10 border border-red-500/30 rounded-xl flex items-center justify-between gap-3">
              <span className="text-xs font-semibold text-red-600">{errorMessage}</span>
              <button
                type="button"
                onClick={() => setManualReloadSeq((s) => s + 1)}
                className="px-3 py-1.5 bg-app-surface border border-border rounded-lg text-xs font-bold text-content-main hover:border-primary transition-colors inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{lt.retryBtn}</span>
              </button>
            </div>
          ) : displayedRows.length === 0 ? (
            <div className="py-10 px-4 text-center bg-app-subtle/60 border border-dashed border-border rounded-xl text-xs text-content-subtle">
              {lt.empty}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {/* PC向け通帳カラムヘッダー */}
              <div className="hidden md:grid md:grid-cols-12 gap-3 px-4 py-2 text-[11px] font-bold text-content-muted border-b border-border">
                <div className="col-span-2">{lt.colDate}</div>
                <div className="col-span-5">{lt.colFlow}</div>
                <div className="col-span-2 text-right">{lt.colAmount}</div>
                <div className="col-span-2 text-right">{lt.colBalance}</div>
                <div className="col-span-1 text-right" />
              </div>

              {displayedRows.map((row) => {
                const isExpanded = Boolean(expandedKeys[row.groupKey]);
                const isInflow = row.direction === "in";
                const isScheduled = !row.isSettled;
                const isDeficit = row.balanceAfter < 0;
                const { label, subLabel } = resolveRowDisplayLabels(row, language);
                const typeBadgeLabel = row.paymentMethodType
                  ? getPaymentMethodTypeLabel(row.paymentMethodType)
                  : null;

                return (
                  <div
                    key={row.groupKey}
                    className={`rounded-xl border transition-colors overflow-hidden ${
                      isScheduled
                        ? "border-dashed border-amber-500/60 bg-accent-light/30"
                        : "border-border bg-app-subtle/40"
                    }`}
                  >
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() => toggleRowExpanded(row.groupKey)}
                      className="w-full text-left px-3.5 py-3 hover:bg-app-subtle/80 transition-colors cursor-pointer"
                    >
                      {/* PC 1行通帳レイアウト */}
                      <div className="hidden md:grid md:grid-cols-12 gap-3 items-center">
                        <div className="col-span-2 font-display text-xs font-bold text-content-main">
                          {formatPassbookDate(row.effectiveDate)}
                        </div>

                        <div className="col-span-5 flex items-center gap-2.5 min-w-0">
                          <div
                            className={`p-2 rounded-lg border shrink-0 ${
                              isInflow
                                ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-600"
                                : isScheduled
                                ? "bg-amber-500/10 border-amber-500/30 text-amber-600"
                                : "bg-app-surface border-border text-primary"
                            }`}
                          >
                            {getFlowIcon(row.flowType)}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-bold text-content-main truncate">
                                {label}
                              </span>
                              <span
                                className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                                  isScheduled
                                    ? "bg-amber-500/15 text-amber-700 border-amber-500/30"
                                    : "bg-primary-light text-primary border-primary-border"
                                }`}
                              >
                                {isScheduled ? lt.statusScheduled : lt.statusSettled}
                              </span>
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-app-surface border border-border text-content-muted">
                                {row.itemCount}
                                {lt.countSuffix}
                              </span>
                            </div>
                            <div className="text-[10px] text-content-subtle truncate mt-0.5">
                              {typeBadgeLabel ? `${typeBadgeLabel} • ${subLabel}` : subLabel}
                            </div>
                          </div>
                        </div>

                        <div
                          className={`col-span-2 text-right font-display text-sm font-extrabold ${
                            isInflow ? "text-emerald-600" : "text-red-600"
                          }`}
                        >
                          {isInflow ? "+" : "-"}
                          {formatCurrency(row.totalAmount)}
                        </div>

                        <div className="col-span-2 text-right">
                          <div
                            className={`font-display text-xs font-bold inline-flex items-center justify-end gap-1 ${
                              isDeficit ? "text-red-600" : "text-content-main"
                            }`}
                          >
                            {isDeficit && <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
                            <span>
                              {row.isProjectedBalance ? `${lt.projectedBalanceLabel} ` : ""}
                              {formatCurrency(row.balanceAfter)}
                            </span>
                          </div>
                          {isDeficit && (
                            <div className="text-[10px] font-bold text-red-600">
                              {lt.shortageWarning}
                            </div>
                          )}
                        </div>

                        <div className="col-span-1 flex justify-end text-content-muted">
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}
                        </div>
                      </div>

                      {/* スマホ 2段コンパクトレイアウト */}
                      <div className="flex md:hidden flex-col gap-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <div
                              className={`p-1.5 rounded-lg border shrink-0 ${
                                isInflow
                                  ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-600"
                                  : isScheduled
                                  ? "bg-amber-500/10 border-amber-500/30 text-amber-600"
                                  : "bg-app-surface border-border text-primary"
                              }`}
                            >
                              {getFlowIcon(row.flowType)}
                            </div>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-display text-[11px] font-bold text-content-muted">
                                  {formatPassbookDate(row.effectiveDate)}
                                </span>
                                <span
                                  className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                                    isScheduled
                                      ? "bg-amber-500/15 text-amber-700 border-amber-500/30"
                                      : "bg-primary-light text-primary border-primary-border"
                                  }`}
                                >
                                  {isScheduled ? lt.statusScheduled : lt.statusSettled}
                                </span>
                                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-app-surface border border-border text-content-muted">
                                  {row.itemCount}
                                  {lt.countSuffix}
                                </span>
                              </div>
                              <div className="text-xs font-bold text-content-main truncate mt-0.5">
                                {label}
                              </div>
                            </div>
                          </div>
                          <div className="text-content-muted pt-1 shrink-0">
                            {isExpanded ? (
                              <ChevronUp className="w-4 h-4" />
                            ) : (
                              <ChevronDown className="w-4 h-4" />
                            )}
                          </div>
                        </div>

                        <div className="flex items-center justify-between pt-1.5 border-t border-border/60">
                          <div
                            className={`font-display text-sm font-extrabold ${
                              isInflow ? "text-emerald-600" : "text-red-600"
                            }`}
                          >
                            {isInflow ? "+" : "-"}
                            {formatCurrency(row.totalAmount)}
                          </div>
                          <div
                            className={`font-display text-xs font-bold flex items-center gap-1 ${
                              isDeficit ? "text-red-600" : "text-content-main"
                            }`}
                          >
                            {isDeficit && <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
                            <span>
                              {row.isProjectedBalance
                                ? `${lt.projectedBalanceLabel}: `
                                : `${lt.colBalance}: `}
                              {formatCurrency(row.balanceAfter)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </button>

                    {/* アコーディオン内訳パネル */}
                    {isExpanded && (
                      <div className="border-t border-border bg-app-surface px-3.5 py-3">
                        <div className="divide-y divide-border/70">
                          {row.items.map((item) => {
                            const displayShop =
                              item.shopName && item.shopName.trim().length > 0
                                ? item.shopName
                                : item.counterpartyAccountName
                                ? `${lt.detailCounterparty} ${item.counterpartyAccountName}`
                                : lt.detailUntitled;

                            return (
                              <div
                                key={item.id}
                                className="py-2.5 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                              >
                                <div className="flex flex-wrap items-center gap-2 min-w-0">
                                  <span className="font-display text-[11px] font-semibold text-content-subtle shrink-0">
                                    {lt.detailUsedDate} {formatPassbookDate(item.date)}
                                  </span>

                                  {item.categoryName && (
                                    <span
                                      className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0"
                                      style={{
                                        borderColor: item.categoryColor || "var(--border-color)",
                                        backgroundColor: item.categoryColor
                                          ? `${item.categoryColor}18`
                                          : "var(--bg-surface-subtle)",
                                        color: "var(--text-main)",
                                      }}
                                    >
                                      <span>{item.categoryIcon || "🏷️"}</span>
                                      <span>{item.categoryName}</span>
                                    </span>
                                  )}

                                  <span className="text-xs font-bold text-content-main truncate">
                                    {displayShop}
                                  </span>

                                  {item.shopName && item.counterpartyAccountName && (
                                    <span className="text-[10px] text-content-subtle shrink-0">
                                      ({lt.detailCounterparty} {item.counterpartyAccountName})
                                    </span>
                                  )}

                                  {!item.isSettled && (
                                    <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-amber-600 shrink-0">
                                      <Clock className="w-3 h-3" />
                                      {lt.statusScheduled}
                                    </span>
                                  )}

                                  {item.note && (
                                    <span className="text-[11px] text-content-muted truncate max-w-xs">
                                      — {item.note}
                                    </span>
                                  )}
                                </div>

                                <div
                                  className={`font-display text-xs font-extrabold shrink-0 text-right ${
                                    isInflow ? "text-emerald-600" : "text-content-main"
                                  }`}
                                >
                                  {isInflow ? "+" : "-"}
                                  {formatCurrency(item.amount)}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
