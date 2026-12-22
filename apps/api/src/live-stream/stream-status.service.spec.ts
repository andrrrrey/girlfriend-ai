import { StreamStatusService } from "./stream-status.service";

const PATH = "/live/unity";
const STARTED = "2026-12-22T10:00:00.000Z";

function setup(opts: { open?: { id: string; startedAt: Date }[]; lockBusy?: boolean; remote?: object } = {}) {
  const relay = { getStatus: jest.fn() };
  const hub = { broadcast: jest.fn() };
  const sessions = {
    findMany: jest.fn(async () => opts.open ?? []),
    create: jest.fn(async ({ data }: any) => ({ id: "new", startedAt: data.startedAt })),
    updateMany: jest.fn(async () => ({ count: 1 })),
  };
  const redis = {
    set: jest.fn(async () => "OK"),
    del: jest.fn(async () => 1),
    get: jest.fn(async () => (opts.remote ? JSON.stringify(opts.remote) : null)),
  };
  const locks = {
    acquire: jest.fn(async () => (opts.lockBusy ? null : { key: "k", token: "t" })),
    extend: jest.fn(async () => true),
    release: jest.fn(async () => undefined),
  };
  const config = { enabled: true, streamPath: PATH, characterId: "char", offlineGraceMs: 30_000 };
  const service = new StreamStatusService(
    config as any, redis as any, locks as any, { liveStreamSession: sessions } as any, relay as any, hub as any,
  );
  const online = () => relay.getStatus.mockResolvedValue({ ok: true, streams: [{ path: PATH, startedAt: STARTED }] });
  const offline = () => relay.getStatus.mockResolvedValue({ ok: true, streams: [] });
  const down = () => relay.getStatus.mockResolvedValue({ ok: false, reason: "network" });
  return { service, config, relay, hub, sessions, redis, locks, online, offline, down };
}

describe("StreamStatusService", () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date("2026-12-22T10:05:00Z") }));
  afterEach(() => jest.useRealTimers());

  it("открывает сессию и сообщает зрителям только об изменениях", async () => {
    const t = setup();
    t.online();
    await t.service.tick();
    await t.service.tick();
    expect(t.service.snapshot()).toEqual({ live: true, sessionId: "new", startedAt: STARTED, relay: "ok" });
    expect(t.sessions.create).toHaveBeenCalledTimes(1);
    expect(t.hub.broadcast).toHaveBeenCalledTimes(1);
  });

  it("не считает эфиром чужой путь публикации", async () => {
    const t = setup();
    t.relay.getStatus.mockResolvedValue({ ok: true, streams: [{ path: "/live/other", startedAt: STARTED }] });
    await t.service.tick();
    expect(t.service.snapshot().live).toBe(false);
    expect(t.sessions.create).not.toHaveBeenCalled();
  });

  it("короткий обрыв сохраняет сессию, долгий — завершает", async () => {
    const t = setup();
    t.online();
    await t.service.tick();
    t.offline();
    await t.service.tick();
    expect(t.service.snapshot()).toMatchObject({ live: false, sessionId: "new" });

    jest.advanceTimersByTime(10_000);
    t.online();
    await t.service.tick();
    expect(t.service.snapshot()).toMatchObject({ live: true, sessionId: "new" });

    t.offline();
    await t.service.tick();
    jest.advanceTimersByTime(30_000);
    await t.service.tick();
    expect(t.service.snapshot()).toMatchObject({ live: false, sessionId: null });
    expect(t.sessions.updateMany).toHaveBeenCalledTimes(1);
  });

  it("терпит два сбоя relay и гасит эфир на третьем", async () => {
    const t = setup();
    t.online();
    await t.service.tick();
    t.down();
    await t.service.tick();
    await t.service.tick();
    expect(t.service.snapshot().live).toBe(true);
    await t.service.tick();
    expect(t.service.snapshot()).toMatchObject({ live: false, relay: "unavailable" });
  });

  it("после рестарта продолжает открытую сессию и закрывает дубли", async () => {
    const startedAt = new Date(STARTED);
    const t = setup({ open: [{ id: "a", startedAt }, { id: "b", startedAt }] });
    t.online();
    await t.service.tick();
    expect(t.service.snapshot()).toMatchObject({ live: true, sessionId: "a" });
    expect(t.sessions.create).not.toHaveBeenCalled();
    expect((t.sessions.updateMany.mock.calls as any)[0][0].where).toEqual({ id: { in: ["b"] } });
  });

  it("выключение в админке завершает сессию и отпускает лок", async () => {
    const t = setup();
    t.online();
    await t.service.tick();
    t.config.enabled = false;
    await t.service.tick();
    await t.service.tick();
    expect(t.service.snapshot()).toMatchObject({ live: false, sessionId: null });
    expect(t.sessions.updateMany).toHaveBeenCalledTimes(1);
    expect(t.locks.release).toHaveBeenCalledTimes(1);
    expect(t.relay.getStatus).toHaveBeenCalledTimes(1);
  });

  it("без лока берёт статус у владельца и сам relay не опрашивает", async () => {
    const remote = { live: true, sessionId: "x", startedAt: STARTED, relay: "ok" };
    const t = setup({ lockBusy: true, remote });
    await t.service.tick();
    expect(t.service.snapshot()).toEqual(remote);
    expect(t.hub.broadcast).toHaveBeenCalledWith({ type: "stream.status", ...remote });
    expect(t.relay.getStatus).not.toHaveBeenCalled();
  });
});
