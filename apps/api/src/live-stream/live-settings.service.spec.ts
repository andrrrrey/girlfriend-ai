import { LiveSettingsService } from "./live-settings.service";

const CHAR = "11111111-2222-4333-8444-555555555555";
const dto = {
  enabled: true, relayBaseUrl: "http://relay:3100/", relayToken: "secret", streamPath: "/live/unity",
  flvUrl: "https://cdn.test/live/unity.flv", hlsUrl: "", characterId: CHAR,
};

function setup() {
  let row: any = null;
  const config: any = { enabled: false };
  const prisma = {
    liveStreamSettings: {
      findUnique: jest.fn(async () => row),
      upsert: jest.fn(async ({ create, update }: any) => (row = row ? { ...row, ...update } : { relayTokenEnc: null, ...create })),
    },
    character: { findFirst: jest.fn(async (): Promise<any> => ({ id: CHAR })) },
  };
  const crypto = {
    encrypt: (s: string) => `enc:${s}`,
    decrypt: jest.fn((s: string) => s.slice(4)),
  };
  const relay = { getStatus: jest.fn() };
  const service = new LiveSettingsService(config, prisma as any, crypto as any, relay as any);
  return { service, config, prisma, crypto, relay, row: () => row };
}

describe("LiveSettingsService", () => {
  it("сохраняет настройки, применяет их сразу и не отдаёт токен", async () => {
    const t = setup();
    await t.service.refresh();
    const changed = jest.fn();
    t.service.onChange(changed);

    const view = await t.service.save(dto, "admin");
    expect(t.row().relayTokenEnc).toBe("enc:secret");
    expect(view).toMatchObject({ enabled: true, relayTokenConfigured: true });
    expect(JSON.stringify(view)).not.toContain("secret");
    expect(t.config).toMatchObject({
      enabled: true, relayBaseUrl: "http://relay:3100", relayToken: "secret", characterId: CHAR,
      playback: { flvUrl: dto.flvUrl },
    });
    expect(changed).toHaveBeenCalledTimes(1);

    await t.service.refresh();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("пустой токен не стирает сохранённый", async () => {
    const t = setup();
    await t.service.save(dto, "admin");
    await t.service.save({ ...dto, relayToken: "" }, "admin");
    expect(t.config.relayToken).toBe("secret");
  });

  it("не включает эфир без обязательных полей, но черновик сохраняет", async () => {
    const t = setup();
    const draft = { ...dto, relayToken: "", flvUrl: "" };
    await expect(t.service.save(draft, "admin")).rejects.toThrow("токен relay-kit, ссылка на видео");
    await t.service.save({ ...draft, enabled: false }, "admin");
    expect(t.config.enabled).toBe(false);
  });

  it("отклоняет скрытого или удалённого персонажа", async () => {
    const t = setup();
    t.prisma.character.findFirst.mockResolvedValue(null);
    await expect(t.service.save(dto, "admin")).rejects.toThrow("Персонаж");
  });

  it("нечитаемый токен выключает эфир и виден в админке", async () => {
    const t = setup();
    await t.service.save(dto, "admin");
    t.crypto.decrypt.mockImplementation(() => {
      throw new Error("bad key");
    });
    await t.service.refresh();
    expect(t.config.enabled).toBe(false);
    expect(await t.service.describe()).toMatchObject({ relayTokenConfigured: false, relayTokenUnreadable: true });
  });

  it("при сбое БД остаётся на прежних настройках", async () => {
    const t = setup();
    await t.service.save(dto, "admin");
    t.prisma.liveStreamSettings.findUnique.mockRejectedValue(new Error("db down"));
    await t.service.refresh();
    expect(t.config.enabled).toBe(true);
  });

  it("проверка связи показывает, идёт ли нужный поток", async () => {
    const t = setup();
    expect(await t.service.check()).toEqual({ ok: false, reason: "not_configured" });
    await t.service.save(dto, "admin");
    t.relay.getStatus.mockResolvedValue({ ok: true, streams: [{ path: "/live/other", startedAt: "" }] });
    expect(await t.service.check()).toEqual({ ok: true, live: false, paths: ["/live/other"] });
  });
});
