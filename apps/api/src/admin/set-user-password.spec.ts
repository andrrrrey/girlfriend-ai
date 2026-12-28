process.env.DATABASE_URL ??= "postgresql://test:test@127.0.0.1:1/test";
process.env.REDIS_URL ??= "redis://127.0.0.1:1";
process.env.JWT_SECRET ??= "test-secret-test-secret-test-secret-1234";

import { type ExecutionContext, type INestApplication, Logger, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import * as bcrypt from "bcrypt";
import { AuthService } from "../auth/auth.service";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { AdminController } from "./admin.controller";

const ADMIN = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const PASSWORD = "new-secret-1";

function makePrisma(user: Record<string, unknown> | null, updated = 1) {
  const prisma: any = {
    user: {
      findFirst: jest.fn().mockResolvedValue(user),
      updateMany: jest.fn().mockResolvedValue({ count: updated }),
    },
    session: { deleteMany: jest.fn().mockResolvedValue({ count: 2 }) },
  };
  prisma.$transaction = jest.fn((fn: (tx: unknown) => unknown) => fn(prisma));
  return prisma;
}

const account = (over = {}) => ({ role: "user", emailVerified: true, passwordHash: "$2b$10$old", ...over });

describe("POST /admin/users/:id/password", () => {
  let app: INestApplication | undefined;
  let logs: jest.SpyInstance;

  beforeEach(() => {
    logs = jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
  });
  afterEach(async () => {
    await app?.close();
    app = undefined;
    logs.mockRestore();
  });

  /** Запрос через настоящие RolesGuard, ValidationPipe и AuthService; роль подставляется вместо JWT. */
  async function request(prisma: any, opts: { role?: string; id?: string; body?: unknown } = {}) {
    const auth = new AuthService(prisma, {} as any, {} as any, {} as any);
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminController],
      providers: [{ provide: AuthService, useValue: auth }],
    })
      .useMocker(() => ({}))
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          ctx.switchToHttp().getRequest().user = { id: ADMIN, role: opts.role ?? "admin" };
          return true;
        },
      })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
    await app.listen(0, "127.0.0.1");
    const res = await fetch(`${await app.getUrl()}/admin/users/${opts.id ?? USER}/password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opts.body ?? { newPassword: PASSWORD }),
    });
    return { status: res.status, text: await res.text() };
  }

  it("меняет хеш, гасит ссылку сброса и удаляет сессии", async () => {
    const prisma = makePrisma(account());
    const res = await request(prisma);

    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({ emailVerified: true });
    const { where, data } = prisma.user.updateMany.mock.calls[0][0];
    expect(where).toEqual({ id: USER, deletedAt: null, role: { not: "admin" } });
    expect(await bcrypt.compare(PASSWORD, data.passwordHash)).toBe(true);
    expect(bcrypt.getRounds(data.passwordHash)).toBe(10);
    expect(data).toMatchObject({ passwordResetToken: null, passwordResetTokenExpiresAt: null });
    expect(Date.now() - data.sessionsRevokedAt.getTime()).toBeLessThan(10_000);
    expect(prisma.session.deleteMany).toHaveBeenCalledWith({ where: { userId: USER } });
  });

  it("пишет в лог, кто и кому сменил пароль, без пароля и хеша", async () => {
    const prisma = makePrisma(account());
    await request(prisma);

    const text = JSON.stringify(logs.mock.calls);
    expect(text).toContain(`password of user ${USER} set by admin ${ADMIN}`);
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(prisma.user.updateMany.mock.calls[0][0].data.passwordHash);
  });

  it.each(["moderator", "user"])("роль %s — 403, база не тронута", async (role) => {
    const prisma = makePrisma(account());
    expect((await request(prisma, { role })).status).toBe(403);
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });

  it("модератору пароль задать можно", async () => {
    expect((await request(makePrisma(account({ role: "moderator" })))).status).toBe(200);
  });

  it.each([
    ["другому администратору", USER, "другому администратору"],
    ["самому себе", ADMIN, "в профиле"],
  ])("%s — 403", async (_name, id, message) => {
    const prisma = makePrisma(account({ role: "admin" }));
    const res = await request(prisma, { id });
    expect(res.status).toBe(403);
    expect(res.text).toContain(message);
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ["короткий", { newPassword: "12345" }],
    ["пустой запрос", {}],
    ["не строка", { newPassword: 1234567 }],
    ["лишнее поле", { newPassword: PASSWORD, role: "admin" }],
  ])("неверный ввод (%s) — 400", async (_name, body) => {
    const prisma = makePrisma(account());
    expect((await request(prisma, { body })).status).toBe(400);
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });

  it("неверный id — 400, несуществующий или удалённый пользователь — 404", async () => {
    expect((await request(makePrisma(null), { id: "abc" })).status).toBe(400);
    await app?.close();
    expect((await request(makePrisma(null))).status).toBe(404);
  });

  it("служебный аккаунт без пароля — 400", async () => {
    const prisma = makePrisma(account({ passwordHash: "!" }));
    expect((await request(prisma)).status).toBe(400);
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });

  it("пользователь стал админом во время запроса — 409, сессии на месте", async () => {
    const prisma = makePrisma(account(), 0);
    expect((await request(prisma)).status).toBe(409);
    expect(prisma.session.deleteMany).not.toHaveBeenCalled();
  });

  it("сообщает, что почта не подтверждена", async () => {
    const res = await request(makePrisma(account({ emailVerified: false })));
    expect(JSON.parse(res.text)).toEqual({ emailVerified: false });
  });
});

it("сброс пароля по ссылке из письма тоже отзывает прежние входы", async () => {
  const prisma: any = {
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: USER, passwordResetTokenExpiresAt: new Date(Date.now() + 60_000) }),
      update: jest.fn(),
    },
    session: { deleteMany: jest.fn() },
  };
  await new AuthService(prisma, {} as any, {} as any, {} as any).resetPassword("token", PASSWORD);
  expect(prisma.user.update.mock.calls[0][0].data.sessionsRevokedAt).toBeInstanceOf(Date);
  expect(prisma.session.deleteMany).toHaveBeenCalledWith({ where: { userId: USER } });
});
