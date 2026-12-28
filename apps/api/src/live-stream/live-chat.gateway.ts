/**
 * WebSocket /live/ws: статус эфира и чат зрителей.
 *
 * Клиент → сервер:
 *   { type: "auth", token }                       — access-токен сайта; можно слать повторно
 *   { type: "chat.send", clientMsgId, content }   — только после auth
 * Сервер → клиент: см. LiveServerFrame.
 *
 * Без auth соединение работает только на чтение. Токен передаётся кадром, а не
 * в URL, чтобы не попадал в логи прокси. Протокол свой, не формат Nest
 * { event, data }, поэтому используется ws напрямую, без @WebSocketGateway.
 */

import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { JwtService } from "@nestjs/jwt";
import type { IncomingMessage, Server } from "http";
import type { Duplex } from "stream";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { LiveChatService } from "./live-chat.service";
import { LiveHubService } from "./live-hub.service";
import { LiveSettingsService } from "./live-settings.service";
import { LIVE_CONFIG, type LiveConfig } from "./live-stream.config";
import { LIVE_PROTOCOL_VERSION, LIVE_WS_PATH, type LiveServerFrame } from "./live-stream.types";

const HEARTBEAT_MS = 30_000;
const MAX_PAYLOAD_BYTES = 16 * 1024;
/** Клиент не успевает читать — отключаем, он переподключится и догрузит историю. */
const MAX_BUFFERED_BYTES = 1024 * 1024;
/** Защита от потока кадров в обход лимита сообщений. */
const FRAMES_WINDOW_MS = 10_000;
const FRAMES_PER_WINDOW = 30;

const CLOSE_POLICY = 1008;
const CLOSE_GOING_AWAY = 1001;
const CLOSE_INTERNAL = 1011;
const CLOSE_RESTART = 1012;

interface Client {
  ip: string;
  alive: boolean;
  user: { id: string; issuedAtSec: number; expiresAtMs: number } | null;
  /** Кадры одного клиента обрабатываются по очереди: auth раньше chat.send. */
  queue: Promise<void>;
  frames: { since: number; count: number };
}

/** IP клиента: каждый доверенный прокси дописывает адрес справа, левее — данные клиента. */
export function clientIp(req: IncomingMessage, trustedProxies: number): string {
  const forwarded = String(req.headers["x-forwarded-for"] ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const ip =
    trustedProxies > 0 && forwarded.length
      ? forwarded[Math.max(0, forwarded.length - trustedProxies)]
      : (req.socket.remoteAddress ?? "unknown");
  return ip.replace(/^::ffff:/, "");
}

@Injectable()
export class LiveChatGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(LiveChatGateway.name);
  private readonly clients = new Map<WebSocket, Client>();
  private wss: WebSocketServer | null = null;
  private heartbeat: NodeJS.Timeout | null = null;

  constructor(
    @Inject(LIVE_CONFIG) private readonly config: LiveConfig,
    private readonly adapterHost: HttpAdapterHost,
    private readonly jwt: JwtService,
    private readonly chat: LiveChatService,
    private readonly hub: LiveHubService,
    private readonly settings: LiveSettingsService,
  ) {}

  onApplicationBootstrap() {
    this.attach(this.adapterHost.httpAdapter.getHttpServer());
    // Клиенты переподключатся сами и получат новые ссылки на видео и персонажа.
    this.settings.onChange(() => {
      for (const ws of this.clients.keys()) ws.close(CLOSE_RESTART);
    });
  }

  onModuleDestroy() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const ws of this.clients.keys()) ws.close(CLOSE_GOING_AWAY);
    this.wss?.close();
  }

  attach(server: Server) {
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
    server.on("upgrade", (req, socket, head) => this.onUpgrade(req, socket, head));
    this.heartbeat = setInterval(() => this.pingAll(), HEARTBEAT_MS);
    this.heartbeat.unref();
  }

  private onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const reject = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (req.url?.split("?")[0] !== LIVE_WS_PATH) return reject("404 Not Found");
    if (!this.isOriginAllowed(req.headers.origin, req.headers.host)) {
      this.logger.warn(`origin rejected: ${req.headers.origin}`);
      return reject("403 Forbidden");
    }
    if (this.clients.size >= this.config.ws.maxClients) return reject("503 Service Unavailable");
    this.wss!.handleUpgrade(req, socket, head, (ws) => void this.onConnection(ws, req));
  }

  private isOriginAllowed(origin: string | undefined, host: string | undefined): boolean {
    if (origin && this.config.ws.origins.includes(origin)) return true;
    // Страница и сокет на одном домене — свой сайт, даже если WEB_URL указывает на другой стенд.
    if (origin && host && (origin === `https://${host}` || origin === `http://${host}`)) return true;
    if (this.config.production) return false;
    return !origin || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  }

  private async onConnection(ws: WebSocket, req: IncomingMessage): Promise<void> {
    const client: Client = {
      ip: clientIp(req, this.config.ws.trustedProxies),
      alive: true,
      user: null,
      queue: Promise.resolve(),
      frames: { since: Date.now(), count: 0 },
    };
    this.clients.set(ws, client);
    const unsubscribe = this.hub.add((frame) => this.send(ws, frame));

    ws.on("pong", () => (client.alive = true));
    ws.on("error", (err) => this.logger.debug(`client error: ${err.message}`));
    ws.on("close", () => {
      this.clients.delete(ws);
      unsubscribe();
    });
    ws.on("message", (data) => {
      if (this.isFlooding(client)) return ws.close(CLOSE_POLICY, "too many frames");
      client.queue = client.queue.then(() => this.onFrame(ws, client, data));
    });

    try {
      const [current, history] = await Promise.all([this.chat.current(), this.chat.history()]);
      this.send(ws, { type: "hello", protocol: LIVE_PROTOCOL_VERSION, ...current, history });
    } catch (err) {
      this.logger.error(`hello failed: ${(err as Error).message}`);
      ws.close(CLOSE_INTERNAL);
    }
  }

  private isFlooding(client: Client): boolean {
    const now = Date.now();
    if (now - client.frames.since > FRAMES_WINDOW_MS) client.frames = { since: now, count: 0 };
    client.frames.count += 1;
    return client.frames.count > FRAMES_PER_WINDOW;
  }

  /** Не бросает: ошибка не должна остановить очередь клиента. */
  private async onFrame(ws: WebSocket, client: Client, data: RawData): Promise<void> {
    if (ws.readyState !== WebSocket.OPEN) return;
    let frame: Record<string, unknown> | null = null;
    try {
      frame = JSON.parse(data.toString());
    } catch {
      /* ниже ответим BAD_REQUEST */
    }
    if (frame?.type === "auth" && typeof frame.token === "string") {
      return this.onAuth(ws, client, frame.token);
    }
    if (
      frame?.type === "chat.send" &&
      typeof frame.content === "string" &&
      typeof frame.clientMsgId === "string" &&
      frame.clientMsgId.length <= 64
    ) {
      return this.onChatSend(ws, client, frame.clientMsgId, frame.content);
    }
    this.send(ws, { type: "error", code: "BAD_REQUEST" });
  }

  private async onAuth(ws: WebSocket, client: Client, token: string): Promise<void> {
    client.user = null;
    try {
      const payload = await this.jwt.verifyAsync<{ sub: string; iat: number; exp: number }>(token);
      client.user = { id: payload.sub, issuedAtSec: payload.iat, expiresAtMs: payload.exp * 1000 };
      this.send(ws, { type: "auth.ok", userId: payload.sub });
    } catch {
      this.send(ws, { type: "error", code: "UNAUTHORIZED" });
    }
  }

  private async onChatSend(ws: WebSocket, client: Client, clientMsgId: string, content: string): Promise<void> {
    // Срок токена проверяем при каждой отправке: соединение живёт дольше.
    if (!client.user || !(client.user.expiresAtMs > Date.now())) {
      client.user = null;
      return this.send(ws, { type: "error", code: "UNAUTHORIZED", clientMsgId });
    }
    try {
      const result = await this.chat.send(client.user.id, client.ip, content, client.user.issuedAtSec);
      if (!result.ok) {
        const { code, retryAfterMs } = result;
        return this.send(ws, { type: "error", code, clientMsgId, ...(retryAfterMs ? { retryAfterMs } : {}) });
      }
      this.send(ws, { type: "chat.ack", clientMsgId, message: result.message });
      void this.chat.deliver(result.message);
    } catch (err) {
      this.logger.error(`chat.send failed: ${(err as Error).message}`);
      this.send(ws, { type: "error", code: "INTERNAL", clientMsgId });
    }
  }

  private send(ws: WebSocket, frame: LiveServerFrame): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > MAX_BUFFERED_BYTES) return ws.terminate();
    ws.send(JSON.stringify(frame));
  }

  private pingAll() {
    for (const [ws, client] of this.clients) {
      if (!client.alive) {
        ws.terminate();
        continue;
      }
      client.alive = false;
      ws.ping();
    }
  }
}
