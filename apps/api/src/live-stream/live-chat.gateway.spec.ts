import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { JwtService } from "@nestjs/jwt";
import { WebSocket } from "ws";
import { clientIp, LiveChatGateway } from "./live-chat.gateway";

// Настоящий сервис при импорте требует полное окружение.
jest.mock("../moderation/moderation.service", () => ({ ModerationService: class {} }));

const ORIGIN = "https://site.test";
const jwt = new JwtService({ secret: "test-secret" });

/** Клиент, который складывает кадры и умеет ждать следующий. */
class TestClient {
  readonly frames: any[] = [];
  private waiters: (() => void)[] = [];
  constructor(readonly ws: WebSocket) {
    ws.on("message", (data) => {
      this.frames.push(JSON.parse(data.toString()));
      this.waiters.splice(0).forEach((wake) => wake());
    });
  }
  async next(): Promise<any> {
    while (!this.frames.length) await new Promise<void>((resolve) => this.waiters.push(resolve));
    return this.frames.shift();
  }
  send(frame: unknown) {
    this.ws.send(typeof frame === "string" ? frame : JSON.stringify(frame));
  }
}

describe("LiveChatGateway", () => {
  let server: Server;
  let gateway: LiveChatGateway;
  let port: number;
  const sockets: WebSocket[] = [];
  const chat = {
    current: jest.fn(async () => ({ enabled: true, live: true })),
    history: jest.fn(async () => ({ sessionId: "s", messages: [], nextCursor: null })),
    send: jest.fn(async (userId: string, _ip: string, content: string): Promise<any> => ({ ok: true, message: { userId, content } })),
    deliver: jest.fn(async () => undefined),
  };
  const config = { enabled: true, production: true, ws: { maxClients: 2, origins: [ORIGIN], trustedProxies: 1 } };

  beforeEach(async () => {
    jest.clearAllMocks();
    const hub = { add: () => () => undefined };
    gateway = new LiveChatGateway(config as any, {} as any, jwt, chat as any, hub as any, {} as any);
    server = createServer();
    gateway.attach(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    sockets.splice(0).forEach((ws) => ws.terminate());
    gateway.onModuleDestroy();
    await new Promise((resolve) => server.close(resolve));
  });

  function open(origin = ORIGIN, path = "/live/ws"): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { origin });
    sockets.push(ws);
    const client = new TestClient(ws);
    return new Promise((resolve, reject) => {
      ws.on("open", () => resolve(client));
      ws.on("error", reject);
    });
  }

  const sendFrame = { type: "chat.send", clientMsgId: "c1", content: "hi" };

  it("гость получает hello, но писать не может", async () => {
    const client = await open();
    expect(await client.next()).toMatchObject({ type: "hello", live: true, history: { sessionId: "s" } });
    client.send(sendFrame);
    expect(await client.next()).toEqual({ type: "error", code: "UNAUTHORIZED", clientMsgId: "c1" });
    expect(chat.send).not.toHaveBeenCalled();
  });

  it("вошедший пользователь пишет от своего id, поля автора из кадра игнорируются", async () => {
    const client = await open();
    await client.next();
    // Без ожидания ответа на auth: порядок кадров гарантирует очередь.
    client.send({ type: "auth", token: jwt.sign({ sub: "u1" }, { expiresIn: 60 }) });
    client.send({ ...sendFrame, userId: "other", username: "admin" });
    expect(await client.next()).toEqual({ type: "auth.ok", userId: "u1" });
    expect(await client.next()).toMatchObject({ type: "chat.ack", clientMsgId: "c1" });
    expect(chat.send).toHaveBeenCalledWith("u1", "127.0.0.1", "hi", expect.any(Number));
    expect(chat.deliver).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["просроченный", () => jwt.sign({ sub: "u1" }, { expiresIn: -1 })],
    ["с чужой подписью", () => new JwtService({ secret: "other" }).sign({ sub: "u1" }, { expiresIn: 60 })],
    ["бессрочный", () => jwt.sign({ sub: "u1" })],
  ])("%s токен не даёт писать", async (_name, token) => {
    const client = await open();
    await client.next();
    client.send({ type: "auth", token: token() });
    client.send(sendFrame);
    const frames = [await client.next(), await client.next()];
    expect(frames[1]).toEqual({ type: "error", code: "UNAUTHORIZED", clientMsgId: "c1" });
    expect(chat.send).not.toHaveBeenCalled();
  });

  it("токен, истёкший после подключения, перестаёт действовать", async () => {
    const client = await open();
    await client.next();
    client.send({ type: "auth", token: jwt.sign({ sub: "u1" }, { expiresIn: 60 }) });
    await client.next();
    const now = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    client.send(sendFrame);
    expect(await client.next()).toMatchObject({ code: "UNAUTHORIZED" });
    now.mockRestore();
  });

  it("неудачная повторная авторизация снимает прежнюю", async () => {
    const client = await open();
    await client.next();
    client.send({ type: "auth", token: jwt.sign({ sub: "u1" }, { expiresIn: 60 }) });
    client.send({ type: "auth", token: "" });
    client.send(sendFrame);
    expect((await client.next()).type).toBe("auth.ok");
    expect(await client.next()).toEqual({ type: "error", code: "UNAUTHORIZED" });
    expect(await client.next()).toMatchObject({ code: "UNAUTHORIZED", clientMsgId: "c1" });
  });

  it("мусорные кадры не роняют соединение", async () => {
    const client = await open();
    await client.next();
    for (const bad of ["{", "null", "[]", { type: "chat.send" }]) {
      client.send(bad);
      expect(await client.next()).toEqual({ type: "error", code: "BAD_REQUEST" });
    }
  });

  it("закрывает соединение при потоке кадров", async () => {
    const client = await open();
    const closed = new Promise<number>((resolve) => client.ws.on("close", resolve));
    for (let i = 0; i < 40; i++) client.send("x");
    expect(await closed).toBe(1008);
  });

  it("пускает страницу с того же домена, даже если его нет в списке", async () => {
    const client = await open(`http://127.0.0.1:${port}`);
    expect(await client.next()).toMatchObject({ type: "hello" });
  });

  it("отклоняет чужой Origin, чужой путь и лишние соединения", async () => {
    await expect(open("https://evil.test")).rejects.toThrow("403");
    await expect(open(ORIGIN, "/other")).rejects.toThrow("404");
    await open();
    await open();
    await expect(open()).rejects.toThrow("503");
  });
});

describe("clientIp", () => {
  const req = (header: string | undefined) =>
    ({ headers: { "x-forwarded-for": header }, socket: { remoteAddress: "::ffff:10.0.0.1" } }) as any;

  it("берёт адрес, дописанный доверенным прокси, а не присланный клиентом", () => {
    expect(clientIp(req("6.6.6.6, 1.2.3.4"), 1)).toBe("1.2.3.4");
    expect(clientIp(req("6.6.6.6, 1.2.3.4, 10.0.0.2"), 2)).toBe("1.2.3.4");
  });

  it("без прокси или без заголовка — адрес сокета", () => {
    expect(clientIp(req("6.6.6.6"), 0)).toBe("10.0.0.1");
    expect(clientIp(req(undefined), 1)).toBe("10.0.0.1");
  });
});
