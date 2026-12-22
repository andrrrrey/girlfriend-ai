/**
 * Настройки эфира из админки: адрес и токен relay-kit, ссылки на видео, персонаж.
 *
 * Хранятся одной строкой в БД, токен зашифрован и наружу не отдаётся. Каждый
 * инстанс API перечитывает строку и обновляет общий объект LIVE_CONFIG, поэтому
 * изменения применяются без перезапуска.
 */

import { BadRequestException, Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import type { LiveStreamSettings } from "@prisma/client";
import { CryptoService } from "../common/crypto.service";
import { PrismaService } from "../prisma.service";
import type { UpdateLiveSettingsDto } from "./live-settings.dto";
import { DEFAULT_STREAM_PATH, LIVE_CONFIG, type LiveConfig, type LiveSettings } from "./live-stream.config";
import { RelayClient } from "./relay.client";

const ROW_ID = "default";
const REFRESH_MS = 5_000;

@Injectable()
export class LiveSettingsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LiveSettingsService.name);
  private readonly listeners = new Set<() => void>();
  private timer: NodeJS.Timeout | null = null;
  private applied = "";

  constructor(
    @Inject(LIVE_CONFIG) private readonly config: LiveConfig,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly relay: RelayClient,
  ) {}

  async onModuleInit() {
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), REFRESH_MS);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Вызывается после применения изменённых настроек. */
  onChange(listener: () => void) {
    this.listeners.add(listener);
  }

  async refresh(): Promise<void> {
    try {
      this.apply(await this.find());
    } catch (err) {
      // Работаем на прежних настройках, пока БД не ответит.
      this.logger.warn(`settings refresh failed: ${(err as Error).message}`);
    }
  }

  /** Для админки: токен — только признаком «задан». */
  async describe() {
    const row = await this.find();
    const token = this.readToken(row);
    return {
      enabled: row?.enabled ?? false,
      relayBaseUrl: row?.relayBaseUrl ?? "",
      relayTokenConfigured: !!token,
      relayTokenUnreadable: token === null,
      streamPath: row?.streamPath ?? DEFAULT_STREAM_PATH,
      flvUrl: row?.flvUrl ?? "",
      hlsUrl: row?.hlsUrl ?? "",
      characterId: row?.characterId ?? null,
    };
  }

  async save(dto: UpdateLiveSettingsDto, adminId: string) {
    const token = dto.relayToken?.trim();
    const data = {
      enabled: dto.enabled,
      relayBaseUrl: dto.relayBaseUrl.trim().replace(/\/+$/, ""),
      streamPath: dto.streamPath.trim(),
      flvUrl: dto.flvUrl.trim(),
      hlsUrl: dto.hlsUrl.trim(),
      characterId: dto.characterId || null,
      updatedBy: adminId,
      // Пустое поле не стирает сохранённый токен.
      ...(token ? { relayTokenEnc: this.crypto.encrypt(token) } : {}),
    };
    if (data.characterId) {
      const character = await this.prisma.character.findFirst({
        where: { id: data.characterId, deletedAt: null, hiddenAt: null },
        select: { id: true },
      });
      if (!character) throw new BadRequestException("Персонаж не найден или скрыт");
    }
    if (data.enabled) {
      const missing = [
        !data.relayBaseUrl && "адрес relay-kit",
        !(token || this.readToken(await this.find())) && "токен relay-kit",
        !data.flvUrl && "ссылка на видео",
        !data.characterId && "персонаж",
      ].filter(Boolean);
      if (missing.length) throw new BadRequestException(`Чтобы включить эфир, заполните: ${missing.join(", ")}`);
    }
    this.apply(
      await this.prisma.liveStreamSettings.upsert({
        where: { id: ROW_ID },
        create: { id: ROW_ID, ...data },
        update: data,
      }),
    );
    return this.describe();
  }

  /** Отвечает ли relay-kit с сохранёнными адресом и токеном и идёт ли поток. */
  async check() {
    if (!this.config.relayBaseUrl) return { ok: false as const, reason: "not_configured" as const };
    const status = await this.relay.getStatus();
    if (!status.ok) return status;
    return {
      ok: true as const,
      live: status.streams.some((s) => s.path === this.config.streamPath),
      paths: status.streams.map((s) => s.path),
    };
  }

  private find() {
    return this.prisma.liveStreamSettings.findUnique({ where: { id: ROW_ID } });
  }

  /** "" — не задан, null — не расшифровался (сменился SECRETS_ENC_KEY). */
  private readToken(row: LiveStreamSettings | null): string | null {
    if (!row?.relayTokenEnc) return "";
    try {
      return this.crypto.decrypt(row.relayTokenEnc);
    } catch {
      return null;
    }
  }

  private apply(row: LiveStreamSettings | null) {
    const relayToken = this.readToken(row) ?? "";
    const next: LiveSettings = {
      enabled: !!(row?.enabled && row.relayBaseUrl && relayToken && row.flvUrl && row.characterId),
      relayBaseUrl: row?.relayBaseUrl ?? "",
      relayToken,
      streamPath: row?.streamPath ?? DEFAULT_STREAM_PATH,
      characterId: row?.characterId ?? "",
      playback: row?.flvUrl ? { flvUrl: row.flvUrl, ...(row.hlsUrl ? { hlsUrl: row.hlsUrl } : {}) } : null,
    };
    const key = JSON.stringify(next);
    if (key === this.applied) return;
    const first = this.applied === "";
    this.applied = key;
    Object.assign(this.config, next);
    if (first) return;
    this.logger.log(`settings changed: enabled=${next.enabled}`);
    this.listeners.forEach((notify) => notify());
  }
}
