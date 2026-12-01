import { NextRequest, NextResponse } from "next/server";
import { asc, eq, isNull } from "drizzle-orm";
import { getCurrentSession } from "@/lib/auth";
import { getTenantDb } from "@/db";
import { logger } from "@/lib/logger";
import {
  buildAccountLedger,
  getCurrentJstYearMonth,
  isValidYearMonth,
} from "@/lib/account-ledger-helpers";

/**
 * GET /api/accounts/ledger?accountId=...&month=YYYY-MM
 * 口座・ウォレット別出納（通帳ビュー）取得API
 */
export async function GET(req: NextRequest) {
  const session = await getCurrentSession();
  if (!session) {
    return NextResponse.json({ error: "認証が必要です。" }, { status: 401 });
  }

  const searchParams = req.nextUrl.searchParams;
  const accountId = searchParams.get("accountId")?.trim() ?? "";
  if (!accountId) {
    return NextResponse.json({ error: "口座ID（accountId）を指定してください。" }, { status: 400 });
  }

  const monthParam = searchParams.get("month");
  const month =
    monthParam !== null && monthParam.trim().length > 0
      ? monthParam.trim()
      : getCurrentJstYearMonth();

  if (!isValidYearMonth(month)) {
    return NextResponse.json(
      { error: "対象年月（month）は YYYY-MM 形式で指定してください。" },
      { status: 400 }
    );
  }

  try {
    const { db, schema } = getTenantDb(session.schemaName);

    // 1. 口座一覧取得（相手先口座名・フォールバック口座解決のため全件取得）および対象口座の存在確認
    const rawAccounts = await db
      .select()
      .from(schema.accounts)
      .orderBy(asc(schema.accounts.sortOrder));

    const targetRawAccount = rawAccounts.find((acc) => acc.id === accountId);
    if (!targetRawAccount) {
      return NextResponse.json({ error: "指定された口座が見つかりません。" }, { status: 404 });
    }

    // 2. 貯蓄ロック・全決済手段（論理削除含む）・費目マスター・有効な明細を取得
    const [targetReservations, allPaymentMethods, allCategories, activeTransactions] =
      await Promise.all([
        db
          .select()
          .from(schema.accountReservations)
          .where(eq(schema.accountReservations.accountId, accountId)),
        db.select().from(schema.paymentMethods),
        db.select().from(schema.categories),
        db
          .select()
          .from(schema.transactions)
          .where(isNull(schema.transactions.deletedAt))
          .orderBy(asc(schema.transactions.date), asc(schema.transactions.createdAt)),
      ]);

    const reservedAmount = targetReservations.reduce((sum, r) => sum + r.amount, 0);
    const availableBalance = targetRawAccount.balance - reservedAmount;

    const ledger = buildAccountLedger({
      targetAccount: {
        ...targetRawAccount,
        reservedAmount,
        availableBalance,
      },
      month,
      accounts: rawAccounts,
      paymentMethods: allPaymentMethods,
      categories: allCategories,
      transactions: activeTransactions,
    });

    return NextResponse.json(ledger);
  } catch (error) {
    logger.error({ error, accountId, month }, "Error fetching account ledger");
    return NextResponse.json(
      { error: "口座・ウォレット別出納の取得に失敗しました。" },
      { status: 500 }
    );
  }
}
