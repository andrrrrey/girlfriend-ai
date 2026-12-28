import { displayName, LiveChatService, normalizeText } from "./live-chat.service";

// Настоящий сервис при импорте требует полное окружение.
jest.mock("../moderation/moderation.service", () => ({ ModerationService: class {} }));

const USER = { id: "11111111-2222-4333-8444-555555555555", nickname: "Nick" };
const ISSUED_AT = 1_000; // время выдачи токена, секунды
const row = (seq: number) => ({
  seq, id: `m${seq}`, sessionId: "s", userId: USER.id, username: "Nick", content: `t${seq}`, createdAt: new Date(0),
});

function setup() {
  const status = { snapshot: jest.fn(() => ({ live: true, sessionId: "s" as string | null, startedAt: null, relay: "ok" })) };
  const prisma = {
    user: { findFirst: jest.fn(async (): Promise<any> => USER) },
    liveStreamSession: { findFirst: jest.fn(async (): Promise<any> => ({ id: "s" })) },
    liveChatMessage: {
      create: jest.fn(async ({ data }: any) => ({ ...row(1), ...data })),
      findMany: jest.fn(async (_args: any): Promise<any[]> => []),
      deleteMany: jest.fn(async ({ where }: any) => ({ count: where.seq.in.length })),
    },
  };
  const limiter = { hit: jest.fn(async () => 0) };
  const moderation = { check: jest.fn(async (_t: any, _o?: any): Promise<any> => ({ allowed: true })) };
  const hub = { publishMessage: jest.fn(async () => undefined) };
  const relay = { sendChat: jest.fn(async () => true) };
  const config = { enabled: true, characterId: "c", playback: null, chat: { maxChars: 10, minIntervalMs: 2000, retentionDays: 30 } };
  const service = new LiveChatService(
    config as any, prisma as any, status as any, limiter as any, moderation as any, hub as any, relay as any, {} as any,
  );
  return { service, status, prisma, limiter, moderation, hub, relay };
}

describe("LiveChatService.send", () => {
  it("сохраняет сообщение с ником из профиля", async () => {
    const t = setup();
    const res = await t.service.send(USER.id, "ip", "  hi \n there ", ISSUED_AT);
    expect(res).toMatchObject({ ok: true, message: { username: "Nick", content: "hi there", userId: USER.id } });
  });

  it.each([
    ["   ", "BAD_REQUEST"],
    ["\u200B\u202E", "BAD_REQUEST"],
    ["x".repeat(11), "TOO_LONG"],
  ])("отклоняет %j: %s, не расходуя лимит", async (content, code) => {
    const t = setup();
    expect(await t.service.send(USER.id, "ip", content, ISSUED_AT)).toEqual({ ok: false, code });
    expect(t.limiter.hit).not.toHaveBeenCalled();
  });

  it("вне эфира, при превышении лимита, без пользователя и при запрете ничего не сохраняет", async () => {
    const cases: [string, (t: ReturnType<typeof setup>) => void][] = [
      ["OFFLINE", (t) => t.status.snapshot.mockReturnValue({ live: false, sessionId: "s", startedAt: null, relay: "ok" })],
      ["RATE_LIMIT", (t) => t.limiter.hit.mockResolvedValue(1500)],
      ["UNAUTHORIZED", (t) => t.prisma.user.findFirst.mockResolvedValue(null)],
      // Пароль сменили после выдачи токена.
      ["UNAUTHORIZED", (t) => t.prisma.user.findFirst.mockResolvedValue({ ...USER, sessionsRevokedAt: new Date(1_001_000) })],
      ["FORBIDDEN", (t) => t.moderation.check.mockResolvedValue({ allowed: false, category: "minor", source: "rules" })],
    ];
    for (const [code, arrange] of cases) {
      const t = setup();
      arrange(t);
      expect(await t.service.send(USER.id, "ip", "hi", ISSUED_AT)).toMatchObject({ ok: false, code });
      expect(t.prisma.liveChatMessage.create).not.toHaveBeenCalled();
    }
  });

  it("эфир закончился во время модерации — сообщение не сохраняется", async () => {
    const t = setup();
    t.moderation.check.mockImplementation(async () => {
      t.status.snapshot.mockReturnValue({ live: false, sessionId: null, startedAt: null, relay: "ok" });
      return { allowed: true };
    });
    expect(await t.service.send(USER.id, "ip", "hi", ISSUED_AT)).toEqual({ ok: false, code: "OFFLINE" });
  });

  it("зависшая LLM-модерация не держит чат дольше таймаута", async () => {
    jest.useFakeTimers();
    try {
      const t = setup();
      t.moderation.check.mockImplementation((_t, o) =>
        o.llmTexts.length ? new Promise(() => undefined) : Promise.resolve({ allowed: true }));
      const pending = t.service.send(USER.id, "ip", "hi", ISSUED_AT);
      await jest.advanceTimersByTimeAsync(5_000);
      expect(await pending).toMatchObject({ ok: true });
    } finally {
      jest.useRealTimers();
    }
  });

  it("сбой Redis не мешает доставке в relay", async () => {
    const t = setup();
    t.hub.publishMessage.mockRejectedValue(new Error("down"));
    await t.service.deliver({ id: "m" } as any);
    expect(t.relay.sendChat).toHaveBeenCalled();
  });
});

describe("LiveChatService.history", () => {
  it("последняя страница: по возрастанию, курсор указывает на самое старое", async () => {
    const t = setup();
    t.prisma.liveChatMessage.findMany.mockResolvedValue([row(5), row(4), row(3)]);
    const res = await t.service.history({ limit: 2 });
    expect(res.messages.map((m) => m.seq)).toEqual([4, 5]);
    expect(res.nextCursor).toBe(4);
  });

  it("after: по возрастанию, курсор указывает на самое новое", async () => {
    const t = setup();
    t.prisma.liveChatMessage.findMany.mockResolvedValue([row(6), row(7), row(8)]);
    const res = await t.service.history({ after: 5, limit: 2 });
    expect(res.messages.map((m) => m.seq)).toEqual([6, 7]);
    expect(res.nextCursor).toBe(7);
  });
});

it("deleteExpired удаляет пачками до конца", async () => {
  const t = setup();
  t.prisma.liveChatMessage.findMany.mockResolvedValueOnce([row(1), row(2)]).mockResolvedValueOnce([row(3)]);
  await t.service.deleteExpired();
  expect(t.prisma.liveChatMessage.deleteMany).toHaveBeenCalledTimes(2);
});

describe("ник и текст", () => {
  it("пустой ник заменяется нейтральным, длинный обрезается", () => {
    expect(displayName({ ...USER, nickname: null })).toBe("user-111111");
    expect(displayName({ ...USER, nickname: "\u200B" })).toBe("user-111111");
    expect(displayName({ ...USER, nickname: "x".repeat(50) })).toHaveLength(32);
  });

  it("перевод строки становится пробелом, невидимые символы исчезают", () => {
    expect(normalizeText("a\nb\u202Ec")).toBe("a bc");
  });
});
