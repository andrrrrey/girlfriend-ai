/**
 * Статус прямого эфира: опрос relay-kit и сессии эфира в БД.
 *
 * При нескольких инстансах API опрашивает один — владелец лока; остальные читают
 * его снимок из Redis. Каждый инстанс сам рассылает изменения своим зрителям.
 */

import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from "@nestjs/common";
import type Redis from "ioredis";
import { REDIS } from "../common/redis.constants";
import { RedisLockService, type LockHandle } from "../common/redis-lock.service";
import { PrismaService } from "../prisma.service";
import { LiveHubService } from "./live-hub.service";
import { LIVE_CONFIG, type LiveConfig } from "./live-stream.config";
import type { LiveStatus, RelayState } from "./live-stream.types";
import { RelayClient } from "./relay.client";

const POLL_MS = 2_000;
const LOCK_KEY = "live-stream:poller";
const STATUS_KEY = "live-stream:status";
/** Срок лока и снимка: столько эфир без опроса считается ещё актуальным. */
const LEASE_MS = 15_000;
/** Столько неудачных опросов подряд — и relay считается недоступным. */
const FAILURES_TO_UNAVAILABLE = 3;
/** Насколько startedAt от relay может опережать наши часы. */
const CLOCK_SKEW_MS = 5 * 60_000;

const OFFLINE: LiveStatus = { live: false, sessionId: null, startedAt: null, relay: "unknown" };

@Injectable()
export class StreamStatusService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(StreamStatusService.name);
  private status: LiveStatus = OFFLINE;
  private lock: LockHandle | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  // Состояние владельца лока
  private relay: RelayState = "unknown";
  private session: { id: string; startedAt: Date } | null = null;
  private offlineSince: number | null = null;
  private failures = 0;

  constructor(
    @Inject(LIVE_CONFIG) private readonly config: LiveConfig,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly locks: RedisLockService,
    private readonly prisma: PrismaService,
    private readonly relayClient: RelayClient,
    private readonly hub: LiveHubService,
  ) {}

  onApplicationBootstrap() {
    this.schedule(0);
  }

  async onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.lock) await this.locks.release(this.lock).catch(() => undefined);
  }

  snapshot(): LiveStatus {
    return this.status;
  }

  private schedule(delayMs: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.tick()
        .catch((err) => this.logger.error(`tick failed: ${err?.message}`))
        .finally(() => this.schedule(POLL_MS));
    }, delayMs);
    this.timer.unref?.();
  }

  /** Один цикл: опрос (если мы владелец лока) или чтение снимка владельца. */
  async tick(): Promise<void> {
    if (!this.config.enabled) {
      await this.stopSession();
      this.setStatus(OFFLINE);
      return;
    }
    if (await this.holdLock()) {
      await this.poll();
      this.setStatus({
        live: this.session !== null && this.offlineSince === null,
        sessionId: this.session?.id ?? null,
        startedAt: this.session?.startedAt.toISOString() ?? null,
        relay: this.relay,
      });
      await this.redis.set(STATUS_KEY, JSON.stringify(this.status), "PX", LEASE_MS);
    } else {
      const raw = await this.redis.get(STATUS_KEY);
      this.setStatus(raw ? (JSON.parse(raw) as LiveStatus) : OFFLINE);
    }
  }

  /** Эфир выключили в админке: закрываем сессию и отпускаем лок. */
  private async stopSession(): Promise<void> {
    if (!this.lock) return;
    if (this.session) await this.endSession(this.session.id);
    await this.redis.del(STATUS_KEY);
    await this.locks.release(this.lock);
    this.lock = null;
  }

  private async holdLock(): Promise<boolean> {
    if (this.lock && (await this.locks.extend(this.lock, LEASE_MS))) return true;
    this.lock = await this.locks.acquire(LOCK_KEY, LEASE_MS);
    if (!this.lock) return false;
    try {
      await this.restore();
      return true;
    } catch (err) {
      // Без восстановленной сессии опрашивать нельзя: завели бы дубль.
      await this.locks.release(this.lock).catch(() => undefined);
      this.lock = null;
      throw err;
    }
  }

  /** Подхватывает открытую сессию после рестарта или смены владельца. */
  private async restore(): Promise<void> {
    this.relay = "unknown";
    this.failures = 0;
    this.session = null;
    const [newest, ...stale] = await this.prisma.liveStreamSession.findMany({
      where: { status: "live" },
      orderBy: { startedAt: "desc" },
      select: { id: true, startedAt: true },
    });
    if (stale.length) {
      await this.prisma.liveStreamSession.updateMany({
        where: { id: { in: stale.map((s) => s.id) } },
        data: { status: "ended", endedAt: new Date() },
      });
    }
    this.session = newest ?? null;
    // Пока relay не подтвердил поток, эфир не показываем.
    this.offlineSince = Date.now();
  }

  private async poll(): Promise<void> {
    const result = await this.relayClient.getStatus();
    if (result.ok) {
      this.failures = 0;
      this.setRelay("ok");
      const stream = result.streams.find((s) => s.path === this.config.streamPath);
      if (stream) await this.onStream(stream.startedAt);
      else this.offlineSince ??= Date.now();
    } else {
      this.failures += 1;
      if (this.failures >= FAILURES_TO_UNAVAILABLE) {
        this.setRelay("unavailable", result.reason);
        this.offlineSince ??= Date.now();
      }
    }
    await this.closeAfterGrace();
  }

  private async onStream(startedAtIso: string): Promise<void> {
    if (!this.session) {
      const parsed = Date.parse(startedAtIso);
      const valid = Number.isFinite(parsed) && parsed <= Date.now() + CLOCK_SKEW_MS;
      this.session = await this.prisma.liveStreamSession.create({
        data: {
          characterId: this.config.characterId,
          streamPath: this.config.streamPath,
          startedAt: valid ? new Date(parsed) : new Date(),
        },
        select: { id: true, startedAt: true },
      });
      this.logger.log(`stream started: session=${this.session.id}`);
    }
    this.offlineSince = null;
  }

  /** Короткий обрыв не завершает сессию: поток может вернуться. */
  private async closeAfterGrace(): Promise<void> {
    if (!this.session || this.offlineSince === null) return;
    if (Date.now() - this.offlineSince < this.config.offlineGraceMs) return;
    await this.endSession(this.session.id);
  }

  private async endSession(id: string): Promise<void> {
    await this.prisma.liveStreamSession.updateMany({
      where: { id, status: "live" },
      data: { status: "ended", endedAt: new Date() },
    });
    this.logger.log(`stream ended: session=${id}`);
    this.session = null;
  }

  private setRelay(next: RelayState, reason?: string) {
    if (this.relay === next) return;
    this.relay = next;
    if (next === "ok") this.logger.log("relay is available");
    else this.logger.warn(`relay is unavailable: ${reason}`);
  }

  private setStatus(next: LiveStatus) {
    const changed = (Object.keys(next) as (keyof LiveStatus)[]).some((k) => next[k] !== this.status[k]);
    this.status = next;
    if (changed) this.hub.broadcast({ type: "stream.status", ...next });
  }
}
