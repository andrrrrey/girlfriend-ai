/**
 * Настройки прямого эфира. Лимиты чата и WebSocket — из env (есть значения по
 * умолчанию), всё остальное админ задаёт в админке, см. LiveSettingsService.
 */

import { loadEnv, type AppEnv } from "@repo/config";
import type { PlaybackDto } from "./live-stream.types";

export const LIVE_CONFIG = Symbol("LIVE_CONFIG");

/** Часть, которую LiveSettingsService обновляет на ходу. */
export interface LiveSettings {
  enabled: boolean;
  relayBaseUrl: string;
  relayToken: string;
  streamPath: string;
  characterId: string;
  playback: PlaybackDto | null;
}

export interface LiveConfig extends LiveSettings {
  production: boolean;
  offlineGraceMs: number;
  chat: {
    maxChars: number;
    minIntervalMs: number;
    maxPerMin: number;
    ipMaxPerMin: number;
    retentionDays: number;
  };
  ws: { maxClients: number; origins: string[]; trustedProxies: number };
}

export const DEFAULT_STREAM_PATH = "/live/unity";

function parseOrigins(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => new URL(item).origin);
}

/** До загрузки настроек из БД эфир выключен. */
export function buildLiveConfig(env: AppEnv = loadEnv()): LiveConfig {
  return {
    enabled: false,
    relayBaseUrl: "",
    relayToken: "",
    streamPath: DEFAULT_STREAM_PATH,
    characterId: "",
    playback: null,
    production: env.ENV === "production",
    offlineGraceMs: env.LIVE_OFFLINE_GRACE_MS,
    chat: {
      maxChars: env.LIVE_CHAT_MAX_CHARS,
      minIntervalMs: env.LIVE_CHAT_MIN_INTERVAL_MS,
      maxPerMin: env.LIVE_CHAT_MAX_PER_MIN,
      ipMaxPerMin: env.LIVE_CHAT_IP_MAX_PER_MIN,
      retentionDays: env.LIVE_CHAT_RETENTION_DAYS,
    },
    ws: {
      maxClients: env.LIVE_WS_MAX_CLIENTS,
      origins: parseOrigins(env.LIVE_WS_ORIGINS || env.WEB_URL),
      trustedProxies: env.LIVE_WS_TRUSTED_PROXIES,
    },
  };
}
