import { NextRequest, NextResponse } from "next/server";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getCurrentSession } from "@/lib/auth";
import { getTenantDb } from "@/db";
import { isValidIsoDateString } from "@/lib/goal-helpers";
import { resolveTransactionWithdrawalDate } from "@/lib/credit-card-helpers";
import { logger } from "@/lib/logger";

class SettleHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}

/**
 * POST /api/transactions/settle
 * 未精算のクレジットカード支出明細（または指定明細）を手動で確定精算する。
 * - deductBalance = true (デフォルト): 引き落とし元口座残高から減額し is_settled = true に更新
 * - deductBalance = false: 口座残高は変更せず is_settled = true のみ更新（手動残高調整済みユーザー向け）
 */
export async function POST(req: NextRequest) {
  const session = await getCurrentSession();
  if (!session) {
    return NextResponse.json({ error: "認証が必要です。" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const paymentMethodId =
    typeof body?.paymentMethodId === "string" ? body.paymentMethodId.trim() : "";
  const scheduledWithdrawalDate =
    typeof body?.scheduledWithdrawalDate === "string" ? body.scheduledWithdrawalDate.trim() : "";
  const rawTxIds = Array.isArray(body?.transactionIds) ? body.transactionIds : null;
  const transactionIds = rawTxIds
    ? rawTxIds
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        .map((id) => id.trim())
    : [];

  if (!paymentMethodId && transactionIds.length === 0) {
    return NextResponse.json(
      { error: "精算対象の決済手段IDまたは明細IDを指定してください。" },
      { status: 400 }
    );
  }

  if (scheduledWithdrawalDate && !isValidIsoDateString(scheduledWithdrawalDate)) {
    return NextResponse.json(
      { error: "引き落とし予定日（scheduledWithdrawalDate）は YYYY-MM-DD 形式で指定してください。" },
      { status: 400 }
    );
  }

  if (body?.deductBalance !== undefined && typeof body.deductBalance !== "boolean") {
    return NextResponse.json(
      { error: "口座残高減額フラグ（deductBalance）は真偽値で指定してください。" },
      { status: 400 }
    );
  }
  const deductBalance = body?.deductBalance !== false;

  try {
    const { db, schema } = getTenantDb(session.schemaName);

    const result = await db.transaction(async (tx) => {
      const paymentMethods = await tx.select().from(schema.paymentMethods);
      const pmMap = new Map(paymentMethods.map((pm) => [pm.id, pm]));

      let targetPm = paymentMethodId ? pmMap.get(paymentMethodId) ?? null : null;
      if (paymentMethodId && !targetPm) {
        throw new SettleHttpError(404, "指定された決済手段が見つかりません。");
      }

      const conditions = [
        isNull(schema.transactions.deletedAt),
        isNull(schema.transactions.parentTransactionId),
        eq(schema.transactions.isSettled, false),
        eq(schema.transactions.type, "expense"),
      ];

      if (paymentMethodId) {
        conditions.push(eq(schema.transactions.paymentMethodId, paymentMethodId));
      }
      if (transactionIds.length > 0) {
        conditions.push(inArray(schema.transactions.id, transactionIds));
      }

      const candidateTargets = await tx
        .select()
        .from(schema.transactions)
        .where(and(...conditions))
        .orderBy(asc(schema.transactions.scheduledWithdrawalDate), asc(schema.transactions.date));

      // scheduledWithdrawalDate 指定時は、DB未設定 (NULL) の古い明細も含めフォールバック算出日と突合する
      const targets = scheduledWithdrawalDate
        ? candidateTargets.filter((txRecord) => {
            if (txRecord.scheduledWithdrawalDate === scheduledWithdrawalDate) {
              return true;
            }
            const pm = txRecord.paymentMethodId ? pmMap.get(txRecord.paymentMethodId) ?? null : null;
            if (!pm) return false;
            return (
              resolveTransactionWithdrawalDate(
                { date: txRecord.date, scheduledWithdrawalDate: txRecord.scheduledWithdrawalDate ?? undefined },
                {
                  closingDay: pm.closingDay ?? undefined,
                  withdrawalDay: pm.withdrawalDay ?? undefined,
                  withdrawalMonthOffset: pm.withdrawalMonthOffset ?? undefined,
                }
              ) === scheduledWithdrawalDate
            );
          })
        : candidateTargets;

      if (targets.length === 0) {
        throw new SettleHttpError(400, "精算対象の未精算明細が見つかりません。");
      }

      if (!targetPm && targets[0]?.paymentMethodId) {
        targetPm = pmMap.get(targets[0].paymentMethodId) ?? null;
      }

      const labelPmName = targetPm?.name || "クレジットカード";
      const labelDate = scheduledWithdrawalDate ? ` (${scheduledWithdrawalDate})` : "";
      const checkpointId = `cp_${crypto.randomUUID().replace(/-/g, "")}`;

      await tx.insert(schema.checkpoints).values({
        id: checkpointId,
        userId: session.userId,
        description: `${labelPmName} 引き落とし手動確定${labelDate} (${targets.length}件)`,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });

      let totalAmount = 0;
      let balanceDeductedCount = 0;
      const settledTransactionIds: string[] = [];

      for (const txRecord of targets) {
        const pm = txRecord.paymentMethodId ? pmMap.get(txRecord.paymentMethodId) ?? null : null;
        const sourceAccountId = pm?.sourceAccountId ?? txRecord.fromAccountId ?? null;
        let balanceDeducted = false;

        if (deductBalance && sourceAccountId) {
          await tx
            .update(schema.accounts)
            .set({ balance: sql`${schema.accounts.balance} - ${txRecord.amount}` })
            .where(eq(schema.accounts.id, sourceAccountId));
          balanceDeducted = true;
          balanceDeductedCount += 1;
        }

        // 積立・投資先口座がある場合は二重加算を防止しつつ受入明細を連動作成
        if (deductBalance && txRecord.toAccountId) {
          const [existingLinked] = await tx
            .select({ id: schema.transactions.id })
            .from(schema.transactions)
            .where(
              and(
                eq(schema.transactions.parentTransactionId, txRecord.id),
                isNull(schema.transactions.deletedAt)
              )
            )
            .limit(1);

          if (!existingLinked) {
            await tx
              .update(schema.accounts)
              .set({ balance: sql`${schema.accounts.balance} + ${txRecord.amount}` })
              .where(eq(schema.accounts.id, txRecord.toAccountId));

            const [destAcc] = await tx
              .select({ name: schema.accounts.name })
              .from(schema.accounts)
              .where(eq(schema.accounts.id, txRecord.toAccountId))
              .limit(1);

            const incomeTxId = `tx_${crypto.randomUUID().replace(/-/g, "")}`;
            await tx.insert(schema.transactions).values({
              id: incomeTxId,
              userId: txRecord.userId,
              type: "transfer",
              date: txRecord.date,
              amount: txRecord.amount,
              toAccountId: txRecord.toAccountId,
              shopName: `${txRecord.shopName || "積立・投資"} (受入)`,
              note: `資金移動受入: ${destAcc?.name || "貯蓄口座"} [${txRecord.note || ""}]`,
              isSettled: true,
              checkpointId,
              parentTransactionId: txRecord.id,
              recurringTemplateId: txRecord.recurringTemplateId,
            });
          }
        }

        await tx
          .update(schema.transactions)
          .set({ isSettled: true, updatedAt: new Date() })
          .where(eq(schema.transactions.id, txRecord.id));

        const modeText = deductBalance
          ? balanceDeducted
            ? "口座残高から減額して精算済みにしました"
            : "精算済みにしました（引落元口座未設定のため残高変更なし）"
          : "口座残高を変更せず精算済みにしました";

        await tx.insert(schema.auditLogs).values({
          id: `log_${crypto.randomUUID().replace(/-/g, "")}`,
          userId: session.userId,
          operatorUserId: session.userId,
          action: "UPDATE",
          entityType: "transaction",
          entityId: txRecord.id,
          summary: `${pm?.name || "クレカ"}「${txRecord.shopName || "明細"}」(${txRecord.amount.toLocaleString("ja-JP")}円) を手動確定により${modeText}`,
          beforeDataJson: { isSettled: false },
          afterDataJson: { isSettled: true, balanceDeducted },
          checkpointId,
        });

        totalAmount += txRecord.amount;
        settledTransactionIds.push(txRecord.id);
      }

      return {
        settledCount: targets.length,
        totalAmount,
        balanceDeductedCount,
        settledTransactionIds,
        labelPmName,
      };
    });

    const balanceNote = deductBalance
      ? result.balanceDeductedCount > 0
        ? "口座残高へ反映しました"
        : "精算済みに更新しました"
      : "口座残高は変更せず精算済みに更新しました";

    return NextResponse.json({
      success: true,
      ...result,
      message: `${result.labelPmName} の未精算明細 ${result.settledCount}件（計 ¥${result.totalAmount.toLocaleString("ja-JP")}）を${balanceNote}。`,
    });
  } catch (error) {
    if (error instanceof SettleHttpError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    logger.error({ error }, "Error settling credit card transactions");
    return NextResponse.json({ error: "引き落とし確定処理に失敗しました。" }, { status: 500 });
  }
}
