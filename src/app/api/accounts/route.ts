import { NextRequest, NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth";
import { getTenantDb } from "@/db";
import { eq, and, isNull } from "drizzle-orm";
import { logger } from "@/lib/logger";
import {
  isValidAmount,
  isValidBalance,
  parseValidAmount,
  parseValidBalance,
  parseValidCreditCardDay,
  parseValidWithdrawalMonthOffset,
} from "@/lib/utils";

/**
 * クレジットカードの締め日・引き落とし日・引き落とし月オフセットを検証する。
 * POST (isCreate: true) では未指定の closingDay/withdrawalDay を null、
 * withdrawalMonthOffset をデフォルト 1（翌月）に正規化する。
 */
function validateCreditCardScheduleFields(
  input: {
    closingDay: unknown;
    withdrawalDay: unknown;
    withdrawalMonthOffset: unknown;
  },
  options: { isCreate: boolean }
):
  | {
      ok: true;
      closingDay: number | null | undefined;
      withdrawalDay: number | null | undefined;
      withdrawalMonthOffset: 0 | 1 | 2 | undefined;
    }
  | { ok: false; error: string } {
  let validClosingDay: number | null | undefined = undefined;
  if (input.closingDay !== undefined) {
    if (input.closingDay === null) {
      validClosingDay = null;
    } else {
      const parsed = parseValidCreditCardDay(input.closingDay);
      if (parsed === null) {
        return {
          ok: false,
          error: "締め日は1〜31の整数、または99（月末）で入力してください。",
        };
      }
      validClosingDay = parsed;
    }
  } else if (options.isCreate) {
    validClosingDay = null;
  }

  let validWithdrawalDay: number | null | undefined = undefined;
  if (input.withdrawalDay !== undefined) {
    if (input.withdrawalDay === null) {
      validWithdrawalDay = null;
    } else {
      const parsed = parseValidCreditCardDay(input.withdrawalDay);
      if (parsed === null) {
        return {
          ok: false,
          error: "引き落とし日は1〜31の整数、または99（月末）で入力してください。",
        };
      }
      validWithdrawalDay = parsed;
    }
  } else if (options.isCreate) {
    validWithdrawalDay = null;
  }

  let validWithdrawalMonthOffset: 0 | 1 | 2 | undefined = undefined;
  if (input.withdrawalMonthOffset !== undefined) {
    if (options.isCreate && input.withdrawalMonthOffset === null) {
      validWithdrawalMonthOffset = 1;
    } else {
      const parsed = parseValidWithdrawalMonthOffset(input.withdrawalMonthOffset);
      if (parsed === null) {
        return {
          ok: false,
          error: "引き落とし月は0（当月）・1（翌月）・2（翌々月）のいずれかで入力してください。",
        };
      }
      validWithdrawalMonthOffset = parsed;
    }
  } else if (options.isCreate) {
    validWithdrawalMonthOffset = 1;
  }

  return {
    ok: true,
    closingDay: validClosingDay,
    withdrawalDay: validWithdrawalDay,
    withdrawalMonthOffset: validWithdrawalMonthOffset,
  };
}

// GET: 口座一覧 & 決済手段 & 資金色分け取得
export async function GET() {
  const session = await getCurrentSession();
  if (!session) {
    return NextResponse.json({ error: "認証が必要です。" }, { status: 401 });
  }

  try {
    const { db, schema } = getTenantDb(session.schemaName);

    // 1. 口座一覧 (論理削除されていないもの)
    const rawAccounts = await db
      .select()
      .from(schema.accounts)
      .where(eq(schema.accounts.isActive, true))
      .orderBy(schema.accounts.sortOrder);

    // 2. 色分け貯蓄（バーチャルロック）一覧
    const reservations = await db.select().from(schema.accountReservations);

    // 3. 口座ごとの実質利用可能残高の計算
    const accounts = rawAccounts.map((acc) => {
      const reserved = reservations
        .filter((r) => r.accountId === acc.id)
        .reduce((sum, r) => sum + r.amount, 0);

      return {
        ...acc,
        reservedAmount: reserved,
        availableBalance: acc.balance - reserved,
      };
    });

    // 4. 決済手段一覧 (論理削除されていないもの)
    const rawPaymentMethods = await db
      .select({
        id: schema.paymentMethods.id,
        name: schema.paymentMethods.name,
        type: schema.paymentMethods.type,
        sourceAccountId: schema.paymentMethods.sourceAccountId,
        sourceAccountName: schema.accounts.name,
        closingDay: schema.paymentMethods.closingDay,
        withdrawalDay: schema.paymentMethods.withdrawalDay,
        withdrawalMonthOffset: schema.paymentMethods.withdrawalMonthOffset,
        isActive: schema.paymentMethods.isActive,
      })
      .from(schema.paymentMethods)
      .leftJoin(schema.accounts, eq(schema.paymentMethods.sourceAccountId, schema.accounts.id))
      .where(eq(schema.paymentMethods.isActive, true));

    return NextResponse.json({ accounts, reservations, paymentMethods: rawPaymentMethods });
  } catch (error) {
    logger.error({ error }, "Error fetching accounts");
    return NextResponse.json({ error: "口座情報の取得に失敗しました。" }, { status: 500 });
  }
}

// POST: 口座の新規追加 / 決済手段の追加 / 資金色分けの追加
export async function POST(req: NextRequest) {
  const session = await getCurrentSession();
  if (!session) {
    return NextResponse.json({ error: "認証が必要です。" }, { status: 401 });
  }

  try {
    const { db, schema } = getTenantDb(session.schemaName);
    const body = await req.json();
    const actionType = body.actionType || "reservation"; // 'account' | 'payment_method' | 'reservation'

    if (actionType === "account") {
      // 1. 口座の新規登録
      const { name, type, balance, icon, color } = body;
      if (!name || !type) {
        return NextResponse.json({ error: "口座名と種別を入力してください。" }, { status: 400 });
      }

      const rawBalance = balance !== undefined && balance !== null && balance !== "" ? balance : 0;
      if (!isValidBalance(rawBalance)) {
        return NextResponse.json({ error: "口座残高は0〜9,999,999,999円の整数で入力してください。" }, { status: 400 });
      }
      const validBalance = parseValidBalance(rawBalance)!;

      const id = `acc_${crypto.randomUUID().replace(/-/g, "")}`;
      await db.insert(schema.accounts).values({
        id,
        name,
        type,
        balance: validBalance,
        icon: icon || (type === "bank" ? "🏛️" : type === "prepaid_wallet" ? "📱" : type === "cash" ? "💵" : "📈"),
        color: color || "#2E7D32",
        sortOrder: 10,
        isActive: true,
      });

      return NextResponse.json({ success: true, id, message: "口座を登録しました。" });
    } else if (actionType === "payment_method") {
      // 2. 決済手段の新規登録
      const { name, type, sourceAccountId, closingDay, withdrawalDay, withdrawalMonthOffset } = body;
      if (!name || !type) {
        return NextResponse.json({ error: "決済手段名と種別を入力してください。" }, { status: 400 });
      }

      let validatedClosingDay = closingDay !== undefined ? closingDay : null;
      let validatedWithdrawalDay = withdrawalDay !== undefined ? withdrawalDay : null;
      let validatedMonthOffset = withdrawalMonthOffset || 0;

      if (type === "credit_card") {
        const schedule = validateCreditCardScheduleFields(
          { closingDay, withdrawalDay, withdrawalMonthOffset },
          { isCreate: true }
        );
        if (!schedule.ok) {
          return NextResponse.json({ error: schedule.error }, { status: 400 });
        }
        validatedClosingDay = schedule.closingDay;
        validatedWithdrawalDay = schedule.withdrawalDay;
        validatedMonthOffset = schedule.withdrawalMonthOffset ?? 1;
      }

      const id = `pm_${crypto.randomUUID().replace(/-/g, "")}`;
      await db.insert(schema.paymentMethods).values({
        id,
        name,
        type,
        sourceAccountId: sourceAccountId || null,
        closingDay: validatedClosingDay,
        withdrawalDay: validatedWithdrawalDay,
        withdrawalMonthOffset: validatedMonthOffset,
        isActive: true,
      });

      return NextResponse.json({ success: true, id, message: "決済手段を登録しました。" });
    } else {
      // 3. 資金色分け (バーチャル貯蓄) の新規追加
      const { accountId, name, amount, color, note } = body;
      if (!accountId || !name || amount === undefined || amount === null) {
        return NextResponse.json({ error: "口座、目的名、金額は必須です。" }, { status: 400 });
      }
      if (!isValidAmount(amount)) {
        return NextResponse.json({ error: "金額は1〜9,999,999,999円の整数で入力してください。" }, { status: 400 });
      }
      const validAmount = parseValidAmount(amount)!;

      const id = `res_${crypto.randomUUID().replace(/-/g, "")}`;
      await db.insert(schema.accountReservations).values({
        id,
        accountId,
        name,
        amount: validAmount,
        color: color || "#E6A15C",
        note,
      });

      return NextResponse.json({ success: true, id, message: "資金色分けを設定しました。" });
    }
  } catch (error) {
    logger.error({ error }, "Error saving account data");
    return NextResponse.json({ error: "口座データの登録に失敗しました。" }, { status: 500 });
  }
}

// PUT: 口座・資金色分け・決済手段の更新
export async function PUT(req: NextRequest) {
  const session = await getCurrentSession();
  if (!session) {
    return NextResponse.json({ error: "認証が必要です。" }, { status: 401 });
  }

  try {
    const { db, schema } = getTenantDb(session.schemaName);
    const body = await req.json();
    const { id, actionType } = body;

    if (!id || !actionType) {
      return NextResponse.json({ error: "更新パラメータが不足しています。" }, { status: 400 });
    }

    if (actionType === "account") {
      const { name, type, balance, icon, color } = body;
      if (balance !== undefined && balance !== null) {
        if (!isValidBalance(balance)) {
          return NextResponse.json({ error: "口座残高は0〜9,999,999,999円の整数で入力してください。" }, { status: 400 });
        }
      }
      const validatedBalance =
        balance !== undefined && balance !== null ? parseValidBalance(balance)! : undefined;

      await db
        .update(schema.accounts)
        .set({
          name: name !== undefined ? name : undefined,
          type: type !== undefined ? type : undefined,
          balance: validatedBalance,
          icon: icon !== undefined ? icon : undefined,
          color: color !== undefined ? color : undefined,
        })
        .where(eq(schema.accounts.id, id));

      return NextResponse.json({ success: true, message: "口座情報を更新しました。" });
    } else if (actionType === "reservation") {
      const { name, amount, color, note, accountId } = body;
      if (amount !== undefined && amount !== null) {
        if (!isValidAmount(amount)) {
          return NextResponse.json({ error: "金額は1〜9,999,999,999円の整数で入力してください。" }, { status: 400 });
        }
      }
      const validatedAmount =
        amount !== undefined && amount !== null ? parseValidAmount(amount)! : undefined;

      await db
        .update(schema.accountReservations)
        .set({
          name: name !== undefined ? name : undefined,
          amount: validatedAmount,
          color: color !== undefined ? color : undefined,
          note: note !== undefined ? note : undefined,
          accountId: accountId !== undefined ? accountId : undefined,
        })
        .where(eq(schema.accountReservations.id, id));

      return NextResponse.json({ success: true, message: "資金色分け設定を更新しました。" });
    } else if (actionType === "payment_method") {
      const { name, type, sourceAccountId, closingDay, withdrawalDay, withdrawalMonthOffset } = body;

      let effectiveType = type;
      if (
        effectiveType === undefined &&
        (closingDay !== undefined ||
          withdrawalDay !== undefined ||
          withdrawalMonthOffset !== undefined)
      ) {
        const [existing] = await db
          .select({ type: schema.paymentMethods.type })
          .from(schema.paymentMethods)
          .where(eq(schema.paymentMethods.id, id));
        effectiveType = existing?.type;
      }

      let validatedClosingDay = closingDay !== undefined ? closingDay : undefined;
      let validatedWithdrawalDay = withdrawalDay !== undefined ? withdrawalDay : undefined;
      let validatedMonthOffset =
        withdrawalMonthOffset !== undefined ? withdrawalMonthOffset : undefined;

      if (effectiveType === "credit_card") {
        const schedule = validateCreditCardScheduleFields(
          { closingDay, withdrawalDay, withdrawalMonthOffset },
          { isCreate: false }
        );
        if (!schedule.ok) {
          return NextResponse.json({ error: schedule.error }, { status: 400 });
        }
        validatedClosingDay = schedule.closingDay;
        validatedWithdrawalDay = schedule.withdrawalDay;
        validatedMonthOffset = schedule.withdrawalMonthOffset;
      }

      await db
        .update(schema.paymentMethods)
        .set({
          name: name !== undefined ? name : undefined,
          type: type !== undefined ? type : undefined,
          sourceAccountId: sourceAccountId !== undefined ? sourceAccountId : undefined,
          closingDay: validatedClosingDay,
          withdrawalDay: validatedWithdrawalDay,
          withdrawalMonthOffset: validatedMonthOffset,
        })
        .where(eq(schema.paymentMethods.id, id));

      return NextResponse.json({ success: true, message: "決済手段を更新しました。" });
    }

    return NextResponse.json({ error: "無効な更新種別です。" }, { status: 400 });
  } catch (error) {
    logger.error({ error }, "Error updating account data");
    return NextResponse.json({ error: "口座データの更新に失敗しました。" }, { status: 500 });
  }
}

// DELETE: 口座・資金色分け・決済手段の削除
export async function DELETE(req: NextRequest) {
  const session = await getCurrentSession();
  if (!session) {
    return NextResponse.json({ error: "認証が必要です。" }, { status: 401 });
  }

  try {
    const { db, schema } = getTenantDb(session.schemaName);
    const searchParams = req.nextUrl.searchParams;
    const id = searchParams.get("id");
    const actionType = searchParams.get("actionType"); // 'account' | 'payment_method' | 'reservation'

    if (!id || !actionType) {
      return NextResponse.json({ error: "削除パラメータが不足しています。" }, { status: 400 });
    }

    if (actionType === "account") {
      // 口座を非アクティブ化 (論理削除)
      await db
        .update(schema.accounts)
        .set({ isActive: false })
        .where(eq(schema.accounts.id, id));

      return NextResponse.json({ success: true, message: "口座を削除しました。" });
    } else if (actionType === "reservation") {
      // 資金色分け設定を物理削除（確保解除）
      await db.delete(schema.accountReservations).where(eq(schema.accountReservations.id, id));

      return NextResponse.json({ success: true, message: "資金色分け設定を削除（確保解除）しました。" });
    } else if (actionType === "payment_method") {
      // 決済手段を非アクティブ化 (論理削除)
      await db
        .update(schema.paymentMethods)
        .set({ isActive: false })
        .where(eq(schema.paymentMethods.id, id));

      return NextResponse.json({ success: true, message: "決済手段を削除しました。" });
    }

    return NextResponse.json({ error: "無効な削除種別です。" }, { status: 400 });
  } catch (error) {
    logger.error({ error }, "Error deleting account data");
    return NextResponse.json({ error: "口座データの削除に失敗しました。" }, { status: 500 });
  }
}
