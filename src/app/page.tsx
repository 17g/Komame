"use client";

import React, { useState, useEffect, useCallback } from "react";
import { Header } from "@/components/Header";
import { Sidebar } from "@/components/Sidebar";
import { BottomNav, TabType } from "@/components/BottomNav";
import { DashboardTab } from "@/components/DashboardTab";
import { SearchTab } from "@/components/SearchTab";
import { RegisterTab } from "@/components/RegisterTab";
import { AccountsTab } from "@/components/AccountsTab";
import { GoalsTab } from "@/components/GoalsTab";
import { AdminTab } from "@/components/AdminTab";
import { Toast } from "@/components/Toast";
import { NotificationBox, NotificationItem } from "@/components/NotificationBox";
import { LeaveGuardModal } from "@/components/LeaveGuardModal";
import {
  UserSession,
  AccountItem,
  AccountReservationItem,
  PaymentMethodItem,
  CategoryItem,
  TransactionItem,
  SavingsGoalItem,
  TagItem,
  RecurringTemplateItem,
} from "@/types";
import { ArrowRight, CheckCircle2, Clock, ShieldAlert } from "lucide-react";
import { useTranslation } from "@/lib/i18n";

export default function Home() {
  const { t } = useTranslation();
  const [user, setUser] = useState<(UserSession & { householdName: string }) | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<TabType>("dashboard");

  // 入力離脱ガード (未保存警告)
  const [isRegisterDirty, setIsRegisterDirty] = useState(false);
  const [pendingTab, setPendingTab] = useState<TabType | null>(null);
  const [showLeaveGuardModal, setShowLeaveGuardModal] = useState(false);

  const handleTabChange = (targetTab: TabType) => {
    if (activeTab === targetTab) return;
    if (activeTab === "register" && isRegisterDirty) {
      setPendingTab(targetTab);
      setShowLeaveGuardModal(true);
      return;
    }
    setActiveTab(targetTab);
  };

  const handleCancelLeave = () => {
    setShowLeaveGuardModal(false);
    setPendingTab(null);
  };

  const handleConfirmLeave = async () => {
    setShowLeaveGuardModal(false);
    setIsRegisterDirty(false);
    try {
      await fetch("/api/drafts?draftType=auto", { method: "DELETE" });
    } catch {
      // ignore
    }
    if (pendingTab) {
      setActiveTab(pendingTab);
      setPendingTab(null);
    }
  };

  // アプリデータ
  const [accounts, setAccounts] = useState<AccountItem[]>([]);
  const [reservations, setReservations] = useState<AccountReservationItem[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodItem[]>([]);
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [transactions, setTransactions] = useState<TransactionItem[]>([]);
  const [goals, setGoals] = useState<SavingsGoalItem[]>([]);
  const [tags, setTags] = useState<TagItem[]>([]);
  const [recurringTemplates, setRecurringTemplates] = useState<RecurringTemplateItem[]>([]);

  // 通知状態 (アプリ内通知ボックス)
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([
    {
      id: "notif-01",
      type: "success",
      title: "次回カード引き落としの原資確認",
      message: "2/27 楽天カード引き落とし予定額（¥85,420）の原資が三井住友銀行に確保されています。",
      createdAt: new Date().toISOString(),
      isRead: false,
    },
    {
      id: "notif-02",
      type: "info",
      title: "貯蓄目標の進捗",
      message: "年間100万円貯蓄チャレンジの達成率が 74% に達しました！素晴らしいペースです🌱",
      createdAt: new Date(Date.now() - 86400000).toISOString(),
      isRead: false,
    },
  ]);

  const unreadNotifCount = notifications.filter((n) => !n.isRead).length;

  const handleMarkAllAsRead = () => {
    setNotifications(notifications.map((n) => ({ ...n, isRead: true })));
    triggerToast("すべての通知を既読にしました");
  };

  // トースト状態
  const [toastMsg, setToastMsg] = useState("");
  const [isToastOpen, setIsToastOpen] = useState(false);

  // 認証フォーム入力
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [householdName, setHouseholdName] = useState("");
  const [authError, setAuthError] = useState("");
  const [authErrorStatus, setAuthErrorStatus] = useState<number | null>(null);
  const [authInfoMessage, setAuthInfoMessage] = useState("");

  const triggerToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setIsToastOpen(true);
  }, []);

  // セッション確認
  const checkSession = async () => {
    try {
      const res = await fetch("/api/auth/me");
      if (res.ok) {
        const data = await res.json();
        if (data.user) {
          setUser(data.user);
          fetchAllData();
        }
      }
    } catch {
      // not logged in
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    checkSession();
  }, []);

  // 全データ取得 (初回・更新時に定例支払いの月次自動同期も実行)
  const fetchAllData = async () => {
    try {
      try {
        const recRes = await fetch("/api/recurring-templates?autoSync=true");
        if (recRes.ok) {
          const recData = await recRes.json();
          setRecurringTemplates(recData.templates || []);
          const syncResult = recData.syncResult;
          if (syncResult && (syncResult.generatedCount > 0 || syncResult.settledCount > 0)) {
            const parts: string[] = [];
            if (syncResult.generatedCount > 0) {
              parts.push(`${t.recurring.autoSyncGenerated} ${syncResult.generatedCount}${t.recurring.countUnit}`);
            }
            if (syncResult.settledCount > 0) {
              parts.push(`${t.recurring.autoSyncSettled} ${syncResult.settledCount}${t.recurring.countUnit}`);
            }
            triggerToast(`${t.recurring.autoSyncToastPrefix} ${parts.join(" / ")}`);
          }
        }
      } catch {
        // ignore recurring auto-sync failure so core data still loads
      }

      const [accRes, catRes, txRes, goalRes, tagRes] = await Promise.all([
        fetch("/api/accounts"),
        fetch("/api/categories"),
        fetch("/api/transactions"),
        fetch("/api/goals"),
        fetch("/api/tags"),
      ]);

      if (accRes.ok) {
        const d = await accRes.json();
        setAccounts(d.accounts || []);
        setReservations(d.reservations || []);
        setPaymentMethods(d.paymentMethods || []);
      }
      if (catRes.ok) {
        const d = await catRes.json();
        setCategories(d.categories || []);
      }
      if (txRes.ok) {
        const d = await txRes.json();
        setTransactions(d.transactions || []);
      }
      if (goalRes.ok) {
        const d = await goalRes.json();
        setGoals(d.goals || []);
      }
      if (tagRes.ok) {
        const d = await tagRes.json();
        setTags(d.tags || []);
      }
    } catch {
      // ignore
    }
  };

  // ログイン実行
  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError("");
    setAuthErrorStatus(null);
    setAuthInfoMessage("");
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });

      const data = await res.json();
      if (res.ok) {
        triggerToast("ログインしました！");
        checkSession();
      } else {
        setAuthErrorStatus(res.status);
        setAuthError(data.error || "ログインに失敗しました。");
      }
    } catch {
      setAuthErrorStatus(null);
      setAuthError("通信エラーが発生しました。");
    }
  };

  // サインアップ（新規世帯登録申請）実行
  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError("");
    setAuthErrorStatus(null);
    setAuthInfoMessage("");
    try {
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, householdName }),
      });

      const data = await res.json();
      if (res.ok) {
        if (data.pendingApproval) {
          const msg = data.message || t.auth.applicationSubmittedDefaultMsg;
          setAuthMode("login");
          setHouseholdName("");
          setPassword("");
          setAuthInfoMessage(msg);
          triggerToast("✓ 新規世帯登録の申請を受け付けました");
        } else {
          triggerToast("新規世帯アカウントを作成しました！");
          checkSession();
        }
      } else {
        setAuthErrorStatus(res.status);
        setAuthError(data.error || "登録申請に失敗しました。");
      }
    } catch {
      setAuthErrorStatus(null);
      setAuthError("通信エラーが発生しました。");
    }
  };

  // ログアウト実行
  const handleLogout = async () => {
    if (activeTab === "register" && isRegisterDirty) {
      if (!window.confirm("入力途中のデータがあります。破棄してログアウトしますか？")) {
        return;
      }
    }
    await fetch("/api/auth/logout", { method: "POST" });
    setUser(null);
    triggerToast("ログアウトしました");
  };

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-app-bg text-content-main">
        <div className="flex flex-col items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-primary-light flex items-center justify-center text-2xl animate-bounce">
            🌱
          </div>
          <span className="text-xs font-bold text-content-muted">Komame を読み込み中...</span>
        </div>
      </div>
    );
  }

  // 未ログイン時: 認証画面
  if (!user) {
    const isTestEnv = process.env.NODE_ENV !== "production";

    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-app-bg text-content-main">
        <div className="max-w-md w-full p-8 bg-app-surface border border-border rounded-3xl shadow-xl flex flex-col gap-5">
          <div className="flex flex-col items-center text-center gap-2.5">
            <div className="w-16 h-16 rounded-2xl overflow-hidden shadow-sm border border-border">
              <img src="/logo.jpg" alt="Komame" className="w-full h-full object-cover" />
            </div>
            <div>
              <h1 className="font-display font-extrabold text-2xl text-primary tracking-tight">
                Komame
              </h1>
              <p className="text-xs text-content-muted mt-1 font-medium">
                こまめに記録、すくすく育つ家計管理
              </p>
            </div>
          </div>

          <div className="flex p-1 bg-app-subtle rounded-xl">
            <button
              onClick={() => {
                setAuthMode("login");
                setAuthError("");
                setAuthErrorStatus(null);
              }}
              className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
                authMode === "login"
                  ? "bg-app-surface text-content-main shadow-xs"
                  : "text-content-muted hover:text-content-main"
              }`}
            >
              {t.auth.loginTab}
            </button>
            <button
              onClick={() => {
                setAuthMode("signup");
                setAuthError("");
                setAuthErrorStatus(null);
                setAuthInfoMessage("");
              }}
              className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
                authMode === "signup"
                  ? "bg-app-surface text-content-main shadow-xs"
                  : "text-content-muted hover:text-content-main"
              }`}
            >
              {t.auth.signupTab}
            </button>
          </div>

          {authInfoMessage && (
            <div className="p-3.5 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 rounded-xl text-xs space-y-1">
              <div className="font-bold flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{t.auth.applicationSubmittedTitle}</span>
              </div>
              <p className="text-[11px] leading-relaxed">{authInfoMessage}</p>
            </div>
          )}

          {authError && (
            <div
              className={`p-3.5 rounded-xl text-xs space-y-1 border ${
                authErrorStatus === 403
                  ? "bg-amber-500/10 text-amber-800 dark:text-amber-300 border-amber-500/30"
                  : "bg-danger-light text-danger border-danger/20"
              }`}
            >
              {authErrorStatus === 403 && (
                <div className="font-bold flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  <span>{t.auth.accessDeniedStatusTitle}</span>
                </div>
              )}
              <p className="font-medium leading-relaxed">{authError}</p>
            </div>
          )}

          <form onSubmit={authMode === "login" ? handleLogin : handleSignup} className="space-y-3.5">
            {authMode === "signup" && (
              <>
                <div className="p-2.5 bg-app-subtle border border-border rounded-xl text-[11px] text-content-muted leading-relaxed flex items-start gap-2">
                  <Clock className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                  <span>{t.auth.approvalRequiredNotice}</span>
                </div>

                <div>
                  <label className="block text-xs font-bold text-content-muted mb-1">
                    {t.auth.householdNameLabel}
                  </label>
                  <input
                    type="text"
                    placeholder={t.auth.householdNamePlaceholder}
                    value={householdName}
                    onChange={(e) => setHouseholdName(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-app-subtle border border-border rounded-xl text-xs font-medium focus:border-primary outline-none text-content-main"
                    required
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-bold text-content-muted mb-1">
                {t.auth.emailLabel}
              </label>
              <input
                type="email"
                placeholder={isTestEnv ? "admin@komame.local" : "user@example.com"}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-app-subtle border border-border rounded-xl text-xs font-medium focus:border-primary outline-none text-content-main"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-content-muted mb-1">
                {t.auth.passwordLabel}
              </label>
              <input
                type="password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-app-subtle border border-border rounded-xl text-xs font-medium focus:border-primary outline-none text-content-main"
                required
              />
            </div>

            <button
              type="submit"
              className="w-full py-3 bg-primary text-white font-bold text-xs rounded-xl flex items-center justify-center gap-1.5 shadow-sm hover:bg-primary-hover active:scale-98 transition-all"
            >
              <span>{authMode === "login" ? t.auth.loginSubmit : t.auth.signupSubmit}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          {authMode === "login" && isTestEnv && (
            <div className="p-3 bg-app-subtle rounded-xl text-[11px] text-content-muted border border-border leading-relaxed flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span>💡 <b>初期デモ管理者アカウント:</b></span>
                <button
                  type="button"
                  onClick={() => {
                    setEmail("admin@komame.local");
                    setPassword("Password123!");
                  }}
                  className="text-primary hover:underline font-bold text-[10px] cursor-pointer"
                >
                  クイック入力
                </button>
              </div>
              <div className="text-[10px] text-content-subtle font-mono">
                ・メール: <code>admin@komame.local</code><br />
                ・パスワード: <code>Password123!</code>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ログイン後: 本格レスポンシブ画面
  return (
    <div className="min-h-screen bg-app-bg text-content-main flex">
      {/* PC表示用 サイドバー (lg以上) */}
      <Sidebar
        user={user}
        unreadCount={unreadNotifCount}
        activeTab={activeTab}
        onChangeTab={handleTabChange}
        onOpenNotification={() => setIsNotifOpen(true)}
        onLogout={handleLogout}
        onTriggerToast={triggerToast}
      />

      {/* メインエリア */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* スマホ・タブレット表示用 ヘッダー (lg未満) */}
        <Header
          user={user}
          unreadCount={unreadNotifCount}
          onOpenNotification={() => setIsNotifOpen(true)}
          onOpenAdmin={() => handleTabChange("admin")}
          onLogout={handleLogout}
          onTriggerToast={triggerToast}
        />

        {/* コンテンツエリア */}
        <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8 overflow-y-auto">
          {activeTab === "dashboard" && (
            <DashboardTab
              accounts={accounts}
              transactions={transactions}
              paymentMethods={paymentMethods}
              onOpenRegister={() => handleTabChange("register")}
              onOpenAllTransactions={() => handleTabChange("search")}
              onRefresh={fetchAllData}
              onTriggerToast={triggerToast}
            />
          )}

          {activeTab === "search" && (
            <SearchTab
              transactions={transactions}
              categories={categories}
              paymentMethods={paymentMethods}
              tags={tags}
              onTriggerToast={triggerToast}
              onRefresh={fetchAllData}
            />
          )}

          {activeTab === "register" && (
            <RegisterTab
              categories={categories}
              paymentMethods={paymentMethods}
              accounts={accounts}
              tags={tags}
              recurringTemplates={recurringTemplates}
              transactions={transactions}
              onRefreshTags={fetchAllData}
              onRefreshData={fetchAllData}
              onSubmitSuccess={() => {
                fetchAllData();
                setIsRegisterDirty(false);
                setActiveTab("dashboard");
              }}
              onTriggerToast={triggerToast}
              onDirtyChange={setIsRegisterDirty}
            />
          )}

          {activeTab === "accounts" && (
            <AccountsTab
              accounts={accounts}
              reservations={reservations}
              paymentMethods={paymentMethods}
              onTriggerToast={triggerToast}
              onRefresh={fetchAllData}
            />
          )}

          {activeTab === "goals" && (
            <GoalsTab
              goals={goals}
              transactions={transactions}
              accounts={accounts}
              categories={categories}
              onTriggerToast={triggerToast}
              onRefreshGoals={fetchAllData}
            />
          )}

          {activeTab === "admin" && (
            <AdminTab
              userRole={user.role}
              isSuperAdmin={Boolean(user.isSuperAdmin)}
              currentHouseholdId={user.householdId || user.activeHouseholdId}
              onTriggerToast={triggerToast}
              onRefreshAll={fetchAllData}
            />
          )}
        </main>

        {/* スマホ・タブレット表示用 ボトムナビゲーション (lg未満) */}
        <BottomNav activeTab={activeTab} onChangeTab={handleTabChange} />

        {/* アプリ内通知ボックス (画面最上位・全画面オーバーレイ) */}
        <NotificationBox
          isOpen={isNotifOpen}
          onClose={() => setIsNotifOpen(false)}
          notifications={notifications}
          onMarkAllAsRead={handleMarkAllAsRead}
        />

        {/* トースト通知 */}
        <Toast
          message={toastMsg}
          isOpen={isToastOpen}
          onClose={() => setIsToastOpen(false)}
        />

        {/* 入力離脱時ガード確認モーダル */}
        <LeaveGuardModal
          isOpen={showLeaveGuardModal}
          onStay={handleCancelLeave}
          onDiscardAndLeave={handleConfirmLeave}
        />
      </div>
    </div>
  );
}
