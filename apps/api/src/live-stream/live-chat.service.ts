/**
 * Чат прямого эфира: история и отправка. Читают все, пишут только вошедшие
 * пользователи — автора и ник определяет сервер, а не клиент.
 */

import { Inject, Injectable, Logger, OnModuleInit } from "@nestjs/common";
import type { LiveChatMessage } from "@prisma/client";
import { isTokenRevoked } from "../auth/token-revocation";
import { SchedulerService } from "../common/scheduler.service";
import { ModerationService } from "../moderation/moderation.service";
import { PrismaService } from "../prisma.service";
import { LiveChatLimiter } from "./live-chat-limiter.service";
import { LiveHubService } from "./live-hub.service";
import { LIVE_CONFIG, type LiveConfig } from "./live-stream.config";
import {
  LIVE_HISTORY_LIMIT,
  LIVE_MAX_NAME_CHARS,
  type LiveCharacterDto,
  type LiveChatMessageDto,
  type LiveCurrentDto,
  type LiveErrorCode,
  type LiveHistoryDto,
} from "./live-stream.types";
import { RelayClient } from "./relay.client";
import { StreamStatusService } from "./stream-status.service";

/** Управляющие, невидимые и bidi-символы: ломают вёрстку чата и субтитры в кадре. */
const CONTROL_CHARS = /[\u0000-\u0008\u000E-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/gu;

/** Чат живой: дольше LLM-модерацию не ждём, словарь к этому моменту уже проверен. */
const LLM_TIMEOUT_MS = 5_000;
const RETENTION_BATCH = 5_000;
const CHARACTER_TTL_MS = 60_000;

export type SendResult =
  | { ok: true; message: LiveChatMessageDto }
  | { ok: false; code: LiveErrorCode; retryAfterMs?: number };

export function normalizeText(value: string): string {
  return value.replace(CONTROL_CHARS, "").replace(/\s+/gu, " ").trim();
}

/** Ник для показа в эфире. Email не подставляем: чат публичный. */
export function displayName(user: { id: string; nickname: string | null }): string {
  const nickname = normalizeText(user.nickname ?? "").slice(0, LIVE_MAX_NAME_CHARS).trim();
  return nickname || `user-${user.id.slice(0, 6)}`;
}

function toDto(row: LiveChatMessage): LiveChatMessageDto {
  return {
    seq: row.seq,
    id: row.id,
    userId: row.userId,
    username: row.username,
    content: row.content,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class LiveChatService implements OnModuleInit {
  private readonly logger = new Logger(LiveChatService.name);
  private character: { id: string; at: number; value: LiveCharacterDto | null } | null = null;

  constructor(
    @Inject(LIVE_CONFIG) private readonly config: LiveConfig,
    private readonly prisma: PrismaService,
    private readonly status: StreamStatusService,
    private readonly limiter: LiveChatLimiter,
    private readonly moderation: ModerationService,
    private readonly hub: LiveHubService,
    private readonly relay: RelayClient,
    private readonly scheduler: SchedulerService,
  ) {}

  onModuleInit() {
    this.scheduler.scheduleDaily("live-chat-retention", 3, () => this.deleteExpired());
  }

  async current(): Promise<LiveCurrentDto> {
    const { enabled, playback, chat } = this.config;
    return {
      enabled,
      ...this.status.snapshot(),
      character: enabled ? await this.getCharacter() : null,
      playback: enabled ? playback : null,
      chatLimits: { maxChars: chat.maxChars, minIntervalMs: chat.minIntervalMs },
    };
  }

  /** История текущего эфира, а вне эфира — последнего завершённого. */
  async history(query: { before?: number; after?: number; limit?: number } = {}): Promise<LiveHistoryDto> {
    const session = this.config.enabled
      ? await this.prisma.liveStreamSession.findFirst({ orderBy: { startedAt: "desc" }, select: { id: true } })
      : null;
    if (!session) return { sessionId: null, messages: [], nextCursor: null };

    const { before, after, limit = LIVE_HISTORY_LIMIT } = query;
    const forward = after !== undefined;
    const rows = await this.prisma.liveChatMessage.findMany({
      where: {
        sessionId: session.id,
        ...(forward ? { seq: { gt: after } } : before !== undefined ? { seq: { lt: before } } : {}),
      },
      orderBy: { seq: forward ? "asc" : "desc" },
      take: limit + 1, // лишняя строка показывает, что есть следующая страница
    });
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const nextCursor = hasMore ? page[page.length - 1].seq : null;
    if (!forward) page.reverse();
    return { sessionId: session.id, messages: page.map(toDto), nextCursor };
  }

  async send(userId: string, ip: string, rawContent: string, issuedAtSec: number): Promise<SendResult> {
    const content = normalizeText(rawContent);
    if (!content) return { ok: false, code: "BAD_REQUEST" };
    if (content.length > this.config.chat.maxChars) return { ok: false, code: "TOO_LONG" };
    if (!this.status.snapshot().live) return { ok: false, code: "OFFLINE" };

    const retryAfterMs = await this.limiter.hit(userId, ip);
    if (retryAfterMs > 0) return { ok: false, code: "RATE_LIMIT", retryAfterMs };

    // Аккаунт могли удалить или сменить ему пароль уже после подключения.
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, nickname: true, sessionsRevokedAt: true },
    });
    if (!user || isTokenRevoked(issuedAtSec, user.sessionsRevokedAt)) return { ok: false, code: "UNAUTHORIZED" };

    const username = displayName(user);
    if (!(await this.isAllowed(userId, username, content))) return { ok: false, code: "FORBIDDEN" };

    // Пока шла модерация, эфир мог закончиться или смениться.
    const { live, sessionId } = this.status.snapshot();
    if (!live || !sessionId) return { ok: false, code: "OFFLINE" };

    const row = await this.prisma.liveChatMessage.create({
      data: { sessionId, userId, username, content },
    });
    return { ok: true, message: toDto(row) };
  }

  /** Показывает сохранённое сообщение всем зрителям и передаёт его в Unity. */
  async deliver(message: LiveChatMessageDto): Promise<void> {
    await Promise.all([
      this.hub.publishMessage(message).catch((err) => this.logger.error(`publish failed: ${err.message}`)),
      this.relay.sendChat(message),
    ]);
  }

  /** Удаляет сообщения завершённых эфиров старше срока хранения. */
  async deleteExpired(): Promise<void> {
    const cutoff = new Date(Date.now() - this.config.chat.retentionDays * 24 * 60 * 60_000);
    let total = 0;
    for (;;) {
      const rows = await this.prisma.liveChatMessage.findMany({
        where: { createdAt: { lt: cutoff }, session: { status: "ended" } },
        select: { seq: true },
        take: RETENTION_BATCH,
      });
      if (!rows.length) break;
      const { count } = await this.prisma.liveChatMessage.deleteMany({
        where: { seq: { in: rows.map((r) => r.seq) } },
      });
      total += count;
    }
    if (total) this.logger.log(`retention: deleted ${total} messages`);
  }

  private async isAllowed(userId: string, username: string, content: string): Promise<boolean> {
    // Ник персонаж тоже может произнести в эфире — проверяем вместе с текстом.
    const texts = [content, username];
    let verdict = await this.moderation.check(texts, { llmTexts: [] });
    if (verdict.allowed) {
      let timer: NodeJS.Timeout | undefined;
      verdict = await Promise.race([
        // sfw: при недоступной LLM остаётся проверка словарём, чат не встаёт.
        this.moderation.check(texts, { llmTexts: [content], contentMode: "sfw" }),
        new Promise<{ allowed: true }>((resolve) => {
          timer = setTimeout(() => resolve({ allowed: true }), LLM_TIMEOUT_MS);
        }),
      ]).finally(() => clearTimeout(timer));
    }
    if (!verdict.allowed) {
      this.logger.warn(`message blocked: user=${userId} category=${verdict.category} source=${verdict.source}`);
    }
    return verdict.allowed;
  }

  private async getCharacter(): Promise<LiveCharacterDto | null> {
    const id = this.config.characterId;
    if (this.character?.id === id && Date.now() - this.character.at < CHARACTER_TTL_MS) return this.character.value;
    const value = await this.prisma.character.findFirst({
      where: { id, deletedAt: null, hiddenAt: null },
      select: { id: true, name: true, avatarUrl: true },
    });
    this.character = { id, at: Date.now(), value };
    return value;
  }
}
