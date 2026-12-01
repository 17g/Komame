"use client";

import React, { useState, useMemo } from "react";
import { formatCurrency } from "@/lib/utils";
import { summarizeAllCreditCards } from "@/lib/credit-card-helpers";
import { AccountItem, TransactionItem, PaymentMethodItem } from "@/types";
import {
  Lock,
  TrendingUp,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Flame,
  ArrowRight,
  ShieldCheck,
  PieChart,
  Wallet,
  CheckCheck,
  X,
} from "lucide-react";
import { useTranslation } from "@/lib/i18n";

function formatScheduleMonthLabel(yearMonth: string, language: string): string {
  const [yyyy, mm] = yearMonth.split("-");
  if (!yyyy || !mm) return yearMonth;
  return language === "ja" ? `${yyyy}年${Number(mm)}月` : `${yyyy}-${mm}`;
}

function formatShortMonthDay(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

interface DashboardTabProps {
  accounts: AccountItem[];
  transactions: TransactionItem[];
  paymentMethods?: PaymentMethodItem[];
  onOpenRegister: () => void;
  onOpenAllTransactions: () => void;
  onRefresh?: () => Promise<void> | void;
  onTriggerToast?: (msg: string) => void;
}

interface CardSettleTarget {
  paymentMethodId: string;
  paymentMethodName: string;
  sourceAccountName: string | null;
  withdrawalDate: string | null;
  yearMonthLabel: string | null;
  count: number;
  amount: number;
}

export function DashboardTab({
  accounts,
  transactions,
  paymentMethods = [],
  onOpenRegister,
  onOpenAllTransactions,
  onRefresh,
  onTriggerToast,
}: DashboardTabProps) {
  const { t, language } = useTranslation();
  const [selectedCardIdx, setSelectedCardIdx] = useState(0);
  const [settleTarget, setSettleTarget] = useState<CardSettleTarget | null>(null);
  const [settleDeductBalance, setSettleDeductBalance] = useState(true);
  const [isSettling, setIsSettling] = useState(false);

  const openSettleModal = (target: CardSettleTarget) => {
    setSettleTarget(target);
    setSettleDeductBalance(true);
  };

  const handleExecuteSettle = async () => {
    if (!settleTarget || isSettling) return;
    setIsSettling(true);
    try {
      const payload: Record<string, unknown> = {
        paymentMethodId: settleTarget.paymentMethodId,
        deductBalance: settleDeductBalance,
      };
      if (settleTarget.withdrawalDate) {
        payload.scheduledWithdrawalDate = settleTarget.withdrawalDate;
      }
      const res = await fetch("/api/transactions/settle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        onTriggerToast?.(data.error || "引き落とし確定処理に失敗しました。");
        return;
      }
      setSettleTarget(null);
      onTriggerToast?.(data.message || "引き落としを精算済みに更新しました。");
      await onRefresh?.();
    } catch {
      onTriggerToast?.("通信エラーが発生しました。");
    } finally {
      setIsSettling(false);
    }
  };

  // 1. 総資産と実質利用可能額の集計
  const totalAssets = accounts.reduce((sum, a) => sum + a.balance, 0);
  const totalReserved = accounts.reduce((sum, a) => sum + (a.reservedAmount || 0), 0);
  const availableBalance = totalAssets - totalReserved;

  // 2. クレジットカード決済手段の抽出
  const creditCards = useMemo(
    () => (paymentMethods || []).filter((pm) => pm.type === "credit_card" && pm.isActive),
    [paymentMethods]
  );

  // 3. 各クレジットカードの未精算明細・月毎引き落とし予定額・累積残高ベース過不足の動的集計
  const { cardSummaries, totalCardSettlements, overallSignal } = useMemo(
    () =>
      summarizeAllCreditCards({
        paymentMethods,
        transactions,
        accounts,
      }),
    [paymentMethods, transactions, accounts]
  );

  // 現在表示対象のカード情報
  const activeCardIdx = Math.min(selectedCardIdx, Math.max(0, cardSummaries.length - 1));
  const activeCardSummary = cardSummaries[activeCardIdx] || null;

  // 4. 費目別の支出比率の集計
  const expenseByCategory = transactions
    .filter((t) => t.type === "expense")
    .reduce((acc, t) => {
      const cat = t.categoryName || "その他";
      acc[cat] = (acc[cat] || 0) + t.amount;
      return acc;
    }, {} as Record<string, number>);

  const totalExpense = Object.values(expenseByCategory).reduce((sum, val) => sum + val, 0) || 1;

  // 5. こまめ活動 (Activity Heatmap) & 連続記録ストリークの動的集計
  const { streakDays, heatmapRows, totalPast4WeeksTx } = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const formatDateStr = (d: Date) => {
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, "0");
      const dd = String(d.getDate()).padStart(2, "0");
      return `${yyyy}-${mm}-${dd}`;
    };

    const todayStr = formatDateStr(today);

    // 日付ごとの明細件数マップ
    const txCountByDate = (transactions || []).reduce((acc, t) => {
      const d = t.date ? t.date.split("T")[0] : t.createdAt ? t.createdAt.split("T")[0] : null;
      if (d) {
        acc[d] = (acc[d] || 0) + 1;
      }
      return acc;
    }, {} as Record<string, number>);

    // 連続記録ストリーク計算（今日記録があれば今日から、なければ昨日から遡って連続記録日数をカウント）
    const hasTodayTx = (txCountByDate[todayStr] || 0) > 0;
    let streak = 0;
    const checkDate = new Date(today);
    if (!hasTodayTx) {
      checkDate.setDate(checkDate.getDate() - 1);
    }
    while (true) {
      const checkStr = formatDateStr(checkDate);
      if ((txCountByDate[checkStr] || 0) > 0) {
        streak++;
        checkDate.setDate(checkDate.getDate() - 1);
      } else {
        break;
      }
    }

    // 4週間のマトリックス計算（月曜始まり: 月=0, ..., 日=6）
    const dayOfWeek = (today.getDay() + 6) % 7;
    const thisMonday = new Date(today);
    thisMonday.setDate(today.getDate() - dayOfWeek);

    const startMonday = new Date(thisMonday);
    startMonday.setDate(thisMonday.getDate() - 21); // 3週間前の月曜日

    const dayLabels = [
      t.common.mon,
      t.common.tue,
      t.common.wed,
      t.common.thu,
      t.common.fri,
      t.common.sat,
      t.common.sun,
    ];

    let total4Weeks = 0;

    const rows = dayLabels.map((dayLabel, dayIdx) => {
      const weekCells = [0, 1, 2, 3].map((weekIdx) => {
        const cellDate = new Date(startMonday);
        cellDate.setDate(startMonday.getDate() + weekIdx * 7 + dayIdx);
        const dateStr = formatDateStr(cellDate);
        const count = txCountByDate[dateStr] || 0;
        const isToday = dateStr === todayStr;
        const isFuture = cellDate.getTime() > today.getTime();

        total4Weeks += count;

        return {
          dateStr,
          displayDate: `${cellDate.getMonth() + 1}/${cellDate.getDate()}`,
          count,
          isToday,
          isFuture,
        };
      });

      return {
        day: dayLabel,
        cells: weekCells,
      };
    });

    return {
      streakDays: streak,
      heatmapRows: rows,
      totalPast4WeeksTx: total4Weeks,
    };
  }, [transactions, t]);

  return (
    <div className="flex flex-col gap-6 pb-20">
      {/* 資産サマリー 3カラムグリッド (PCで横並び、スマホで2〜3分割) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {/* 総資産カード */}
        <div className="p-5 bg-app-surface border border-border rounded-2xl shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs font-bold text-content-muted">
            <span>💰 {t.dashboard.totalAssets}</span>
            <TrendingUp className="w-4 h-4 text-primary" />
          </div>
          <div className="my-2 font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-content-main">
            {formatCurrency(totalAssets)}
          </div>
          <div className="flex items-center gap-1 text-xs font-bold text-primary">
            <span>+0.5%</span>
          </div>
        </div>

        {/* 実質利用可能額カード */}
        <div className="p-5 bg-app-surface border border-border rounded-2xl shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs font-bold text-content-muted">
            <span>💳 {t.dashboard.availableBalance}</span>
            <Lock className="w-4 h-4 text-accent" />
          </div>
          <div className="my-2 font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-content-main">
            {formatCurrency(availableBalance)}
          </div>
          <div className="text-xs font-semibold text-accent bg-accent-light px-2 py-0.5 rounded-md w-fit">
            <span>🔒 {t.dashboard.savingsLock} {formatCurrency(totalReserved)}</span>
          </div>
        </div>

        {/* クレジットカード引き落とし予定 アラートカード */}
        <div
          className={`p-5 bg-gradient-to-br from-app-surface to-app-subtle border border-l-4 rounded-2xl shadow-sm flex flex-col justify-between sm:col-span-2 lg:col-span-1 ${
            overallSignal === "shortage"
              ? "border-rose-300 dark:border-rose-900/60 border-l-rose-500"
              : overallSignal === "warning"
              ? "border-amber-300 dark:border-amber-900/60 border-l-amber-500"
              : "border-primary-border border-l-primary"
          }`}
        >
          {/* 上部ヘッダー & シグナルバッジ */}
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-bold text-primary flex items-center gap-1.5 truncate">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span className="truncate">{t.dashboard.upcomingCardSettlement}</span>
            </div>

            {/* 3段階シグナルバッジ */}
            {overallSignal === "sufficient" ? (
              <span className="flex items-center gap-1 text-[11px] font-bold text-emerald-700 bg-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 px-2 py-0.5 rounded-full shrink-0">
                <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                {t.dashboard.fundsReady}
              </span>
            ) : overallSignal === "warning" ? (
              <span
                className="flex items-center gap-1 text-[11px] font-bold text-amber-800 bg-amber-100 dark:bg-amber-950/50 dark:text-amber-300 px-2 py-0.5 rounded-full shrink-0"
                title={t.dashboard.fundsWarning}
              >
                <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                {t.dashboard.fundsWarning}
              </span>
            ) : (
              <span
                className="flex items-center gap-1 text-[11px] font-bold text-rose-700 bg-rose-100 dark:bg-rose-950/50 dark:text-rose-300 px-2 py-0.5 rounded-full shrink-0"
                title={t.dashboard.fundsShortage}
              >
                <AlertCircle className="w-3 h-3 text-rose-600 shrink-0" />
                {t.dashboard.fundsShortage}
              </span>
            )}
          </div>

          {/* メイン詳細部 (上部サマリー & 中部月毎一覧) */}
          {activeCardSummary ? (
            <div className="my-2">
              <div className="flex items-center justify-between text-xs text-content-muted">
                <span className="font-semibold truncate">
                  {activeCardSummary.paymentMethod.name}
                  {activeCardSummary.sourceAccount
                    ? ` (${activeCardSummary.sourceAccount.name})`
                    : ` (${t.dashboard.unlinkedAccount})`}
                </span>
                {cardSummaries.length > 1 && (
                  <span className="text-[10px] text-content-subtle shrink-0">
                    {activeCardIdx + 1}/{cardSummaries.length}
                  </span>
                )}
              </div>

              <div className="font-display text-2xl font-extrabold text-content-main mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span>{formatCurrency(activeCardSummary.totalAmount)}</span>
                {cardSummaries.length > 1 &&
                  totalCardSettlements !== activeCardSummary.totalAmount && (
                    <span className="text-[11px] font-medium text-content-muted">
                      ({t.dashboard.allCardsTotalLabel}: {formatCurrency(totalCardSettlements)})
                    </span>
                  )}
              </div>

              {/* 口座突合状態の補助テキスト */}
              {activeCardSummary.totalAmount > 0 ? (
                <div className="text-[11px] mt-1">
                  {activeCardSummary.signal === "sufficient" ? (
                    <span className="text-emerald-700 dark:text-emerald-400">
                      {language === "ja"
                        ? `${
                            activeCardSummary.isUsingHouseholdFallback
                              ? "世帯利用可能残高"
                              : "利用可能残高"
                          } ${formatCurrency(activeCardSummary.comparisonAvailable)} (${
                            t.dashboard.scheduleSufficient
                          })`
                        : `${
                            activeCardSummary.isUsingHouseholdFallback
                              ? "Household available"
                              : "Available"
                          }: ${formatCurrency(activeCardSummary.comparisonAvailable)} (${
                            t.dashboard.scheduleSufficient
                          })`}
                    </span>
                  ) : activeCardSummary.signal === "warning" ? (
                    <span className="text-amber-700 dark:text-amber-400">
                      {language === "ja" ? (
                        <>
                          総残高は充足。貯蓄ロック枠からあと{" "}
                          <b>{formatCurrency(activeCardSummary.shortageAmount)}</b> の充当が必要
                        </>
                      ) : (
                        <>
                          Total balance ok;{" "}
                          <b>{formatCurrency(activeCardSummary.shortageAmount)}</b> needed from
                          savings
                        </>
                      )}
                    </span>
                  ) : (
                    <span className="text-rose-600 dark:text-rose-400 font-semibold">
                      {language === "ja" ? (
                        <>
                          {activeCardSummary.isUsingHouseholdFallback
                            ? "世帯総残高があと "
                            : "口座残高があと "}
                          <b>{formatCurrency(activeCardSummary.shortageAmount)}</b> 不足しています
                        </>
                      ) : (
                        <>
                          Short by <b>{formatCurrency(activeCardSummary.shortageAmount)}</b>
                        </>
                      )}
                    </span>
                  )}
                  {activeCardSummary.isUsingHouseholdFallback && (
                    <span className="ml-1 text-[10px] text-content-subtle">
                      ({t.dashboard.householdFallbackNote})
                    </span>
                  )}
                </div>
              ) : (
                <p className="text-[11px] text-content-muted mt-1">
                  {t.dashboard.noUnsettledCardUsage}
                </p>
              )}

              {/* 中部: 選択中カードの月毎引き落とし予定一覧 (累積残高ベース) */}
              {activeCardSummary.monthlySchedules.length > 0 && (
                <div className="mt-2.5 pt-2 border-t border-border/50">
                  <div className="flex items-center justify-between text-[10px] font-bold text-content-muted mb-1.5">
                    <span>{t.dashboard.monthlyScheduleTitle}</span>
                    <span>
                      {language === "ja"
                        ? `${activeCardSummary.monthlySchedules.length}ヶ月分`
                        : `${activeCardSummary.monthlySchedules.length} mo`}
                    </span>
                  </div>
                  <div className="space-y-1.5 max-h-44 overflow-y-auto pr-0.5">
                    {activeCardSummary.monthlySchedules.map((schedule) => {
                      const signalBadgeClass =
                        schedule.signal === "shortage"
                          ? "text-rose-700 bg-rose-100 dark:bg-rose-950/50 dark:text-rose-300"
                          : schedule.signal === "warning"
                          ? "text-amber-800 bg-amber-100 dark:bg-amber-950/50 dark:text-amber-300"
                          : "text-emerald-700 bg-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300";

                      const rowBorderClass =
                        schedule.signal === "shortage"
                          ? "border-rose-200/80 dark:border-rose-900/50"
                          : schedule.signal === "warning"
                          ? "border-amber-200/80 dark:border-amber-900/50"
                          : "border-border/70";

                      return (
                        <div
                          key={schedule.yearMonth}
                          className={`px-2.5 py-1.5 rounded-xl bg-app-surface/90 border ${rowBorderClass} flex flex-col gap-0.5`}
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="font-bold text-content-main shrink-0">
                                {formatScheduleMonthLabel(schedule.yearMonth, language)}
                              </span>
                              <span className="text-[10px] text-content-subtle truncate">
                                ({formatShortMonthDay(schedule.withdrawalDate)}
                                {language === "ja" ? "引落" : ""})
                              </span>
                              {schedule.isNearestMonth && (
                                <span className="text-[9px] font-bold px-1.5 py-[1px] rounded-full bg-primary-light text-primary border border-primary-border shrink-0">
                                  {t.dashboard.nearestMonthBadge}
                                </span>
                              )}
                            </div>
                            <span className="font-display font-extrabold text-content-main shrink-0">
                              {formatCurrency(schedule.amount)}
                            </span>
                          </div>

                          <div className="flex items-center justify-between gap-2 text-[10px]">
                            <div className="flex items-center gap-1.5">
                              <span className="text-content-muted">
                                {language === "ja"
                                  ? `${schedule.count}件`
                                  : `${schedule.count} ${schedule.count === 1 ? "item" : "items"}`}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  openSettleModal({
                                    paymentMethodId: activeCardSummary.paymentMethod.id,
                                    paymentMethodName: activeCardSummary.paymentMethod.name,
                                    sourceAccountName: activeCardSummary.sourceAccount?.name ?? null,
                                    withdrawalDate: schedule.withdrawalDate,
                                    yearMonthLabel: formatScheduleMonthLabel(
                                      schedule.yearMonth,
                                      language
                                    ),
                                    count: schedule.count,
                                    amount: schedule.amount,
                                  })
                                }
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-primary-light hover:bg-primary/15 text-primary border border-primary-border font-bold transition-colors cursor-pointer"
                                title={
                                  language === "ja"
                                    ? "この月の引き落としを手動で確定精算"
                                    : "Mark this month's withdrawal as settled"
                                }
                              >
                                <CheckCheck className="w-2.5 h-2.5" />
                                <span>{language === "ja" ? "精算確定" : "Settle"}</span>
                              </button>
                            </div>
                            <span
                              className={`font-bold px-1.5 py-0.5 rounded-full truncate ${signalBadgeClass}`}
                            >
                              {schedule.signal === "sufficient"
                                ? t.dashboard.scheduleSufficient
                                : schedule.signal === "warning"
                                ? language === "ja"
                                  ? `${t.dashboard.scheduleWarningPrefix} ${formatCurrency(
                                      schedule.shortageAmount
                                    )} ${t.dashboard.scheduleWarningSuffix}`
                                  : `${t.dashboard.scheduleWarningPrefix} ${formatCurrency(
                                      schedule.shortageAmount
                                    )}`
                                : language === "ja"
                                ? `${t.dashboard.scheduleShortagePrefix} ${formatCurrency(
                                    schedule.shortageAmount
                                  )} ${t.dashboard.scheduleShortageSuffix}`
                                : `${t.dashboard.scheduleShortagePrefix} ${formatCurrency(
                                    schedule.shortageAmount
                                  )}`}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="my-2 py-1 text-center">
              <div className="font-display text-2xl font-extrabold text-content-main">
                {formatCurrency(0)}
              </div>
              <p className="text-xs text-content-muted mt-1">
                {creditCards.length === 0
                  ? t.dashboard.noCreditCardRegistered
                  : t.dashboard.noUnsettledCardUsage}
              </p>
            </div>
          )}

          {/* 下部: カウントダウン & 複数カード切替ピル */}
          <div className="pt-2 border-t border-border/50 flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[11px] text-content-subtle">
              {activeCardSummary ? (
                <>
                  <span>
                    {activeCardSummary.diffDays === 0 ? (
                      <b className="text-primary">
                        {language === "ja" ? "本日引き落とし日" : "Withdrawal due today"}
                      </b>
                    ) : activeCardSummary.diffDays > 0 ? (
                      language === "ja" ? (
                        <>
                          口座引落まであと <b>{activeCardSummary.diffDays}日</b> (
                          {activeCardSummary.nextWithdrawalDate})
                        </>
                      ) : (
                        <>
                          Due in <b>{activeCardSummary.diffDays}d</b> (
                          {activeCardSummary.nextWithdrawalDate})
                        </>
                      )
                    ) : (
                      <span className="text-rose-600 font-semibold">
                        {language === "ja"
                          ? `引落予定日経過 (${Math.abs(activeCardSummary.diffDays)}日前: ${
                              activeCardSummary.nextWithdrawalDate
                            })`
                          : `Past due (${Math.abs(activeCardSummary.diffDays)}d ago: ${
                              activeCardSummary.nextWithdrawalDate
                            })`}
                      </span>
                    )}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <span>
                      {language === "ja"
                        ? `未精算 ${activeCardSummary.unsettledCount}件`
                        : `${activeCardSummary.unsettledCount} unsettled`}
                    </span>
                    {activeCardSummary.unsettledCount > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          openSettleModal({
                            paymentMethodId: activeCardSummary.paymentMethod.id,
                            paymentMethodName: activeCardSummary.paymentMethod.name,
                            sourceAccountName: activeCardSummary.sourceAccount?.name ?? null,
                            withdrawalDate: null,
                            yearMonthLabel: null,
                            count: activeCardSummary.unsettledCount,
                            amount: activeCardSummary.totalAmount,
                          })
                        }
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-primary text-white hover:opacity-90 font-bold text-[10px] transition-opacity cursor-pointer"
                      >
                        <CheckCheck className="w-3 h-3" />
                        <span>{language === "ja" ? "引き落とし確定" : "Settle All"}</span>
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <span>{language === "ja" ? "引き落とし予定なし" : "No scheduled withdrawals"}</span>
              )}
            </div>

            {/* 複数クレジットカード登録時のセレクターピル */}
            {cardSummaries.length > 1 && (
              <div className="flex items-center gap-1.5 overflow-x-auto pt-1 no-scrollbar">
                {cardSummaries.map((c, idx) => (
                  <button
                    key={c.paymentMethod.id}
                    onClick={() => setSelectedCardIdx(idx)}
                    className={`px-2 py-0.5 rounded-lg text-[10px] font-bold shrink-0 transition-all flex items-center gap-1 cursor-pointer ${
                      activeCardIdx === idx
                        ? "bg-primary text-white shadow-2xs"
                        : "bg-app-surface text-content-muted border border-border hover:text-content-main"
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        c.signal === "shortage"
                          ? "bg-rose-500"
                          : c.signal === "warning"
                          ? "bg-amber-500"
                          : "bg-emerald-500"
                      }`}
                    />
                    <span>{c.paymentMethod.name}</span>
                    <span className="opacity-80">({formatCurrency(c.totalAmount)})</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* こまめ活動 (草生やしストリーク) & こまめちゃん成長ウィジェット */}
      <div className="p-5 bg-app-surface border border-border rounded-2xl shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
          <div>
            <div className="flex items-center gap-2">
              <Flame className="w-5 h-5 text-accent" />
              <span className="text-sm font-bold text-content-main">
                {t.dashboard.streakTitle}
              </span>
            </div>
            <p className="text-[11px] text-content-muted mt-0.5">
              {t.dashboard.streakDesc}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-primary bg-primary-light px-3 py-1 rounded-full border border-primary-border flex items-center gap-1">
              <span>🔥</span>
              <span>
                {streakDays > 0
                  ? language === "ja"
                    ? `${streakDays}日連続こまめ記録中`
                    : `${streakDays}-day recording streak`
                  : language === "ja"
                  ? "今日からこまめに記録！"
                  : "Start your streak today!"}
              </span>
            </span>
          </div>
        </div>

        {/* 4週間のカレンダー風ストリークグリッド */}
        <div className="p-3 bg-app-subtle border border-border rounded-xl">
          {/* 週ヘッダー (曜日列 + 3週前, 2週前, 先週, 今週) */}
          <div className="grid grid-cols-5 gap-2 mb-2 text-center text-[10px] font-bold text-content-muted border-b border-border/60 pb-1">
            <span className="text-content-subtle">曜日</span>
            <span>{t.common.threeWeeksAgo}</span>
            <span>{t.common.twoWeeksAgo}</span>
            <span>{t.common.lastWeek}</span>
            <span className="text-primary">{t.common.thisWeek}</span>
          </div>

          {/* 曜日ラベル + 4週 × 7日のマトリックス */}
          <div className="space-y-1.5">
            {heatmapRows.map((row, rIdx) => (
              <div key={rIdx} className="grid grid-cols-5 items-center gap-2">
                {/* 曜日ラベル */}
                <span className="text-[10px] font-bold text-content-muted text-center">
                  {row.day}
                </span>

                {/* 4週分のセル */}
                {row.cells.map((cell, cIdx) => {
                  let bgClass = "bg-app-surface border-border";
                  let textClass = "text-content-subtle";

                  if (cell.isFuture) {
                    bgClass = "bg-app-surface/30 border-border/40";
                    textClass = "text-transparent";
                  } else if (cell.count === 1) {
                    bgClass = "bg-primary/25 border-primary/40";
                    textClass = "text-primary font-semibold";
                  } else if (cell.count === 2) {
                    bgClass = "bg-primary/50 border-primary/60";
                    textClass = "text-white font-bold";
                  } else if (cell.count >= 3) {
                    bgClass = "bg-primary text-white border-primary";
                    textClass = "text-white font-extrabold";
                  }

                  const todayRing = cell.isToday
                    ? "ring-2 ring-primary ring-offset-1 font-bold"
                    : "";

                  return (
                    <div
                      key={cIdx}
                      className={`h-7 rounded-md border flex items-center justify-center text-[10px] transition-transform hover:scale-105 cursor-pointer shadow-2xs ${bgClass} ${textClass} ${todayRing}`}
                      title={`${cell.dateStr} (${row.day}): ${cell.count}件の記録${
                        cell.isToday ? " [今日]" : ""
                      }`}
                    >
                      {cell.count > 0 ? cell.count : cell.isToday ? "・" : ""}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>

          {/* 凡例 (Less -> More) */}
          <div className="flex items-center justify-between gap-1.5 mt-3 pt-2 border-t border-border/60 text-[10px] text-content-muted font-medium">
            <span className="text-content-subtle">
              {language === "ja"
                ? `直近4週間: 合計 ${totalPast4WeeksTx}件記録`
                : `4-Week Total: ${totalPast4WeeksTx} entries`}
            </span>
            <div className="flex items-center gap-1.5">
              <span>{t.common.less}</span>
              <div className="w-3 h-3 rounded-xs bg-app-surface border border-border" />
              <div className="w-3 h-3 rounded-xs bg-primary/25 border border-primary/40" />
              <div className="w-3 h-3 rounded-xs bg-primary/50 border border-primary/60" />
              <div className="w-3 h-3 rounded-xs bg-primary" />
              <span>{t.common.more}</span>
            </div>
          </div>
        </div>

        <div className="mt-3 text-right">
          <span className="text-xs text-content-muted font-medium">
            {t.dashboard.sproutGrowing}
          </span>
        </div>
      </div>

      {/* 2カラム分割: 費目別支出比率 ＆ 最近の明細リスト */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        
        {/* 費目別の支出比率 (プロポーショナルバー) */}
        <div className="p-5 bg-app-surface border border-border rounded-2xl shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <PieChart className="w-4 h-4 text-primary" />
              <span className="text-sm font-bold text-content-main">
                {t.dashboard.expenseCategoryRatio}
              </span>
            </div>
            <span className="text-xs font-bold text-content-muted">
              合計 {formatCurrency(totalExpense)}
            </span>
          </div>

          {/* プロポーショナルバー */}
          <div className="w-full h-4 rounded-full overflow-hidden flex bg-app-subtle mb-4">
            {Object.entries(expenseByCategory).map(([category, amount], idx) => {
              const ratio = (amount / totalExpense) * 100;
              const colors = ["#2E7D32", "#E6A15C", "#2563EB", "#7C3AED", "#DB2777", "#059669"];
              return (
                <div
                  key={idx}
                  style={{ width: `${ratio}%`, backgroundColor: colors[idx % colors.length] }}
                  title={`${category}: ${formatCurrency(amount)} (${ratio.toFixed(1)}%)`}
                />
              );
            })}
          </div>

          {/* 費目別内訳リスト */}
          <div className="grid grid-cols-2 gap-2 text-xs">
            {Object.entries(expenseByCategory).map(([category, amount], idx) => {
              const ratio = ((amount / totalExpense) * 100).toFixed(1);
              const colors = ["#2E7D32", "#E6A15C", "#2563EB", "#7C3AED", "#DB2777", "#059669"];
              return (
                <div key={idx} className="flex items-center justify-between p-2 rounded-lg bg-app-subtle">
                  <div className="flex items-center gap-2">
                    <div
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: colors[idx % colors.length] }}
                    />
                    <span className="font-medium text-content-main truncate">{category}</span>
                  </div>
                  <span className="font-bold text-content-muted">{ratio}%</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* 最近の明細リスト ＆ クイック記帳 */}
        <div className="p-5 bg-app-surface border border-border rounded-2xl shadow-sm flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <Wallet className="w-4 h-4 text-primary" />
                <span className="text-sm font-bold text-content-main">
                  {t.dashboard.recentTransactions}
                </span>
              </div>
              <button
                onClick={onOpenRegister}
                className="text-xs font-bold text-primary hover:underline cursor-pointer"
              >
                + 記帳する
              </button>
            </div>

            <div className="divide-y divide-border">
              {transactions.slice(0, 4).map((tx) => (
                <div key={tx.id} className="py-2.5 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-xs shadow-2xs shrink-0"
                      style={{
                        backgroundColor:
                          tx.type === "income"
                            ? "#10B98120"
                            : tx.type === "transfer"
                            ? "#6366F120"
                            : `${tx.categoryColor || "#2E7D32"}20`,
                      }}
                    >
                      {tx.type === "income" ? "💰" : tx.type === "transfer" ? "🔄" : tx.categoryIcon || "🥦"}
                    </div>
                    <div>
                      <div className="text-xs font-bold text-content-main">
                        {tx.shopName || (tx.type === "income" ? "給与・収入" : "明細")}
                      </div>
                      <div className="text-[10px] text-content-subtle">
                        {tx.date} • {tx.paymentMethodName || "現金"}
                      </div>
                    </div>
                  </div>
                  <div
                    className={`font-display text-xs font-extrabold ${
                      tx.type === "income"
                        ? "text-emerald-600"
                        : tx.type === "transfer"
                        ? "text-indigo-600"
                        : "text-content-main"
                    }`}
                  >
                    {tx.type === "income" ? "+" : tx.type === "transfer" ? "↔" : "-"}
                    {formatCurrency(tx.amount)}
                  </div>
                </div>
              ))}
              {transactions.length === 0 && (
                <div className="text-xs text-content-subtle text-center py-6">
                  {t.dashboard.noTransactions}
                </div>
              )}
            </div>
          </div>

          <button
            onClick={onOpenAllTransactions}
            className="w-full mt-4 py-2 bg-app-subtle hover:bg-border/60 text-content-main text-xs font-bold rounded-xl flex items-center justify-center gap-1 transition-colors cursor-pointer"
          >
            <span>{t.dashboard.viewAllTransactions}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

      </div>

      {/* クレジットカード引き落とし手動確定（精算）確認モーダル */}
      {settleTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="card-settle-modal-title"
        >
          <div className="w-full max-w-md bg-app-surface border border-border rounded-2xl shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckCheck className="w-5 h-5 text-primary" />
                <h3
                  id="card-settle-modal-title"
                  className="text-sm font-extrabold text-content-main"
                >
                  {language === "ja" ? "カード引き落としの確定精算" : "Confirm Card Settlement"}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => !isSettling && setSettleTarget(null)}
                className="p-1 rounded-lg text-content-muted hover:text-content-main hover:bg-app-subtle transition-colors cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <div className="p-3.5 rounded-xl bg-app-subtle border border-border space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-content-muted">
                    {language === "ja" ? "対象カード" : "Card"}
                  </span>
                  <span className="font-bold text-content-main">
                    {settleTarget.paymentMethodName}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-content-muted">
                    {language === "ja" ? "対象範囲" : "Scope"}
                  </span>
                  <span className="font-bold text-content-main">
                    {settleTarget.withdrawalDate
                      ? `${settleTarget.yearMonthLabel ?? ""} (${settleTarget.withdrawalDate})`
                      : language === "ja"
                      ? "未精算明細すべて"
                      : "All unsettled items"}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-content-muted">
                    {language === "ja" ? "対象件数 / 合計額" : "Items / Total"}
                  </span>
                  <span className="font-display font-extrabold text-sm text-content-main">
                    {settleTarget.count}
                    {language === "ja" ? "件" : " items"} / {formatCurrency(settleTarget.amount)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-content-muted">
                    {language === "ja" ? "引落元口座" : "Source Account"}
                  </span>
                  <span className="font-semibold text-content-main">
                    {settleTarget.sourceAccountName ||
                      (language === "ja" ? "未設定（残高変更なし）" : "Not linked")}
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                <div className="font-bold text-content-main">
                  {language === "ja" ? "口座残高への反映方法" : "Balance Update Mode"}
                </div>

                <label
                  className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors ${
                    settleDeductBalance
                      ? "bg-primary-light/60 border-primary-border"
                      : "bg-app-surface border-border hover:bg-app-subtle"
                  }`}
                >
                  <input
                    type="radio"
                    name="settleDeductBalance"
                    checked={settleDeductBalance}
                    onChange={() => setSettleDeductBalance(true)}
                    className="mt-0.5 accent-primary"
                  />
                  <div>
                    <div className="font-bold text-content-main">
                      {language === "ja"
                        ? "口座残高から減額して精算済みにする（推奨）"
                        : "Deduct from account balance & mark settled (Recommended)"}
                    </div>
                    <p className="text-[11px] text-content-muted mt-0.5">
                      {language === "ja"
                        ? "引き落とし元口座の残高から合計額を差し引き、対象明細を精算済みにします。"
                        : "Subtracts the total from the linked account and marks transactions as settled."}
                    </p>
                  </div>
                </label>

                <label
                  className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors ${
                    !settleDeductBalance
                      ? "bg-primary-light/60 border-primary-border"
                      : "bg-app-surface border-border hover:bg-app-subtle"
                  }`}
                >
                  <input
                    type="radio"
                    name="settleDeductBalance"
                    checked={!settleDeductBalance}
                    onChange={() => setSettleDeductBalance(false)}
                    className="mt-0.5 accent-primary"
                  />
                  <div>
                    <div className="font-bold text-content-main">
                      {language === "ja"
                        ? "口座残高は変更せず精算済みにする"
                        : "Mark settled without changing balance"}
                    </div>
                    <p className="text-[11px] text-content-muted mt-0.5">
                      {language === "ja"
                        ? "すでに手動で口座残高を実残高へ調整済みの場合はこちらを選択してください。"
                        : "Choose this if you have already adjusted the account balance manually."}
                    </p>
                  </div>
                </label>
              </div>

              <p className="text-[11px] text-content-subtle">
                {language === "ja"
                  ? "※ この操作は監査ログに記録され、24時間以内であれば管理タブのリバートから取り消せます。"
                  : "* Recorded in audit logs and reversible within 24 hours via checkpoint revert."}
              </p>
            </div>

            <div className="px-5 py-3.5 border-t border-border bg-app-subtle/60 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={isSettling}
                onClick={() => setSettleTarget(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-content-muted hover:text-content-main hover:bg-border/50 transition-colors cursor-pointer disabled:opacity-50"
              >
                {language === "ja" ? "キャンセル" : "Cancel"}
              </button>
              <button
                type="button"
                disabled={isSettling}
                onClick={handleExecuteSettle}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-primary text-white hover:opacity-90 transition-opacity flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>
                  {isSettling
                    ? language === "ja"
                      ? "精算処理中..."
                      : "Settling..."
                    : language === "ja"
                    ? "精算を確定する"
                    : "Confirm Settlement"}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
