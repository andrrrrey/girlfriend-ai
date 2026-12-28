import { CreditGrantsService, GRANT_INTERVAL_MS } from "./credit-grants";

function setup(schedule: Record<string, unknown>, userId: string | null = "user-1") {
  const row: any = { id: "s-1", paymentId: "pay-1", transactionId: "tx-1", credits: 300, status: "active", payment: { userId, productTitle: "Год" }, ...schedule };
  const tx = { creditsDelta: 300 };
  const prisma: any = {
    $queryRaw: async () => [],
    creditGrantSchedule: {
      findMany: async () => (row.status === "active" && row.nextAt <= new Date() ? [row] : []),
      findUnique: async () => ({ ...row }),
      update: async ({ data }: any) => Object.assign(row, data),
    },
    paymentTransaction: { update: async ({ data }: any) => { tx.creditsDelta += data.creditsDelta.increment; } },
  };
  prisma.$transaction = async (fn: any) => fn(prisma);
  const wallet: any = { creditTx: jest.fn() };
  return { row, tx, wallet, service: new CreditGrantsService(prisma, wallet, { scheduleInterval: jest.fn() } as any) };
}

describe("CreditGrantsService", () => {
  it("выдаёт порцию, сдвигает срок и увеличивает сумму для возврата", async () => {
    const { service, row, tx, wallet } = setup({ remaining: 11, nextAt: new Date(Date.now() - 1000) });
    expect(await service.runDue()).toBe(1);
    expect(await service.runDue()).toBe(0);
    expect(wallet.creditTx).toHaveBeenCalledTimes(1);
    expect(row.remaining).toBe(10);
    expect(tx.creditsDelta).toBe(600);
  });

  it("после простоя догоняет пропущенное с разными ключами и закрывает расписание", async () => {
    const { service, row, wallet } = setup({ remaining: 2, nextAt: new Date(Date.now() - 3 * GRANT_INTERVAL_MS) });
    expect(await service.runDue()).toBe(2);
    expect(new Set(wallet.creditTx.mock.calls.map((c: any) => c[1].operationKey)).size).toBe(2);
    expect(row.status).toBe("done");
  });

  it("удалённому пользователю не начисляет", async () => {
    const { service, row, wallet } = setup({ remaining: 2, nextAt: new Date(0) }, null);
    await service.runDue();
    expect(wallet.creditTx).not.toHaveBeenCalled();
    expect(row.status).toBe("canceled");
  });
});
