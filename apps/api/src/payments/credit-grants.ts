/**
 * @file credit-grants.ts
 * @description Выдача токенов порциями: годовой тариф оплачен сразу, а токены
 * приходят раз в 30 дней. Первую порцию выдаёт сама покупка, остальные — runDue().
 *
 * creditsDelta транзакции растёт с каждой порцией, поэтому возврат денег
 * отменяет ровно столько токенов, сколько уже выдано.
 */

import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import type { Payment, Prisma } from "@prisma/client";
import { SchedulerService } from "../common/scheduler.service";
import { PrismaService } from "../prisma.service";
import { WalletService } from "../billing/wallet.service";

type Db = Prisma.TransactionClient;

export const GRANT_INTERVAL_MS = 30 * 86_400_000;
const RUN_INTERVAL_MS = 60 * 60_000;
const BATCH_SIZE = 200;

/** Заводит расписание остальных порций покупки; у обычных тарифов ничего не делает. */
export async function scheduleGrants(db: Db, payment: Payment, transactionId: string): Promise<void> {
  const grants = payment.creditGrants ?? 1;
  if (payment.credits <= 0 || grants <= 1) return;
  await db.creditGrantSchedule.create({
    data: {
      paymentId: payment.id,
      transactionId,
      credits: payment.credits,
      remaining: grants - 1,
      nextAt: new Date(Date.now() + GRANT_INTERVAL_MS),
    },
  });
}

/** Останавливает (возврат, чарджбэк) или возобновляет (чарджбэк отменён) выдачу порций. */
export async function setGrantsActive(db: Db, transactionId: string, active: boolean): Promise<void> {
  await db.creditGrantSchedule.updateMany({
    where: { transactionId, status: active ? "canceled" : "active" },
    data: { status: active ? "active" : "canceled" },
  });
}

@Injectable()
export class CreditGrantsService implements OnModuleInit {
  private readonly logger = new Logger(CreditGrantsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    private readonly scheduler: SchedulerService,
  ) {}

  onModuleInit(): void {
    this.scheduler.scheduleInterval("payment-credit-grants", RUN_INTERVAL_MS, () => this.runDue().then(() => undefined));
  }

  /** Выдаёт все наступившие порции. Сбой одной не мешает остальным. */
  async runDue(): Promise<number> {
    const due = await this.prisma.creditGrantSchedule.findMany({
      where: { status: "active", nextAt: { lte: new Date() } },
      orderBy: { nextAt: "asc" },
      take: BATCH_SIZE,
      select: { id: true, paymentId: true },
    });
    let granted = 0;
    for (const row of due) {
      try {
        granted += await this.prisma.$transaction((db) => this.grant(db, row.id, row.paymentId));
      } catch (err: any) {
        this.logger.error(`credit grant ${row.id} failed: ${err?.message}`);
      }
    }
    return granted;
  }

  private async grant(db: Db, id: string, paymentId: string): Promise<number> {
    // Та же блокировка, что у FulfillmentService: возврат и выдача не пересекутся.
    await db.$queryRaw`SELECT "id" FROM "payments" WHERE "id" = ${paymentId}::uuid FOR UPDATE`;
    const schedule = await db.creditGrantSchedule.findUnique({ where: { id }, include: { payment: true } });
    if (!schedule || schedule.status !== "active") return 0;
    const { userId, productTitle } = schedule.payment;
    if (!userId) {
      await db.creditGrantSchedule.update({ where: { id }, data: { status: "canceled" } });
      return 0;
    }

    let { remaining } = schedule;
    let nextAt = schedule.nextAt.getTime();
    let granted = 0;
    // Сервис мог простаивать дольше месяца: догоняем все пропущенные порции.
    while (remaining > 0 && nextAt <= Date.now()) {
      await this.wallet.creditTx(db, {
        userId,
        amount: schedule.credits,
        type: "topup",
        operationKey: `payment:${schedule.transactionId}:grant:${remaining}`,
        reason: productTitle,
      });
      remaining--;
      granted++;
      nextAt += GRANT_INTERVAL_MS;
    }
    if (granted === 0) return 0;
    await db.paymentTransaction.update({
      where: { id: schedule.transactionId },
      data: { creditsDelta: { increment: schedule.credits * granted } },
    });
    await db.creditGrantSchedule.update({
      where: { id },
      data: { remaining, nextAt: new Date(nextAt), status: remaining > 0 ? "active" : "done" },
    });
    return granted;
  }
}
