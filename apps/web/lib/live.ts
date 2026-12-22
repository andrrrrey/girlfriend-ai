/**
 * Прямой эфир: формы данных API (/live/*, WebSocket /live/ws — см. docs/live-stream.md)
 * и общий для меню и баннеров опрос «идёт ли эфир».
 */

import { useEffect, useState } from "react";
import { apiFetch } from "./api";

export interface LivePlayback {
  flvUrl: string;
  hlsUrl?: string;
}

export interface LiveStatus {
  live: boolean;
  sessionId: string | null;
  startedAt: string | null;
  relay: "ok" | "unavailable" | "unknown";
}

export interface LiveCurrent extends LiveStatus {
  /** false — эфир не настроен на этом стенде. */
  enabled: boolean;
  character: { id: string; name: string; avatarUrl: string | null } | null;
  playback: LivePlayback | null;
  chatLimits: { maxChars: number; minIntervalMs: number };
}

export interface LiveMessage {
  seq: number;
  id: string;
  userId: string;
  username: string;
  content: string;
  createdAt: string;
}

export interface LiveHistory {
  sessionId: string | null;
  messages: LiveMessage[];
  nextCursor: number | null;
}

export type LiveErrorCode =
  | "BAD_REQUEST"
  | "TOO_LONG"
  | "RATE_LIMIT"
  | "OFFLINE"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "INTERNAL";

export type LiveFrame =
  | ({ type: "hello"; history: LiveHistory } & LiveCurrent)
  | { type: "auth.ok"; userId: string }
  | { type: "chat.message"; message: LiveMessage }
  | { type: "chat.ack"; clientMsgId: string; message: LiveMessage }
  | ({ type: "stream.status" } & LiveStatus)
  | { type: "error"; code: LiveErrorCode; clientMsgId?: string; retryAfterMs?: number };

export function getLiveHistory(query: { before?: number; after?: number; limit?: number }): Promise<LiveHistory> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) params.set(key, String(value));
  return apiFetch<LiveHistory>(`/live/chat/messages?${params}`);
}

const POLL_MS = 60_000;
const listeners = new Set<(value: LiveCurrent) => void>();
let latest: LiveCurrent | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

function poll() {
  if (document.visibilityState !== "visible") return;
  apiFetch<LiveCurrent>("/live/current")
    .then((value) => {
      latest = value;
      listeners.forEach((notify) => notify(value));
    })
    .catch(() => undefined);
}

/** Статус эфира; один опрос раз в минуту на вкладку, сколько бы компонентов его ни читали. */
export function useLiveCurrent(): LiveCurrent | null {
  const [value, setValue] = useState<LiveCurrent | null>(latest);
  useEffect(() => {
    if (latest) setValue(latest);
    listeners.add(setValue);
    if (!timer) {
      poll();
      timer = setInterval(poll, POLL_MS);
      document.addEventListener("visibilitychange", poll);
    }
    return () => {
      listeners.delete(setValue);
      if (listeners.size === 0 && timer) {
        clearInterval(timer);
        timer = null;
        document.removeEventListener("visibilitychange", poll);
      }
    };
  }, []);
  return value;
}

export interface LiveSettings {
  enabled: boolean;
  relayBaseUrl: string;
  relayTokenConfigured: boolean;
  relayTokenUnreadable: boolean;
  streamPath: string;
  flvUrl: string;
  hlsUrl: string;
  characterId: string | null;
}

export type LiveCheckResult = { ok: true; live: boolean; paths: string[] } | { ok: false; reason: string };

export const adminLive = {
  get: (): Promise<LiveSettings> => apiFetch("/admin/live-stream"),

  /** Пустой токен не меняет сохранённый. */
  save({ relayTokenConfigured: _c, relayTokenUnreadable: _u, ...data }: LiveSettings, relayToken: string): Promise<LiveSettings> {
    return apiFetch("/admin/live-stream", { method: "PUT", body: JSON.stringify({ ...data, relayToken }) });
  },

  check: (): Promise<LiveCheckResult> => apiFetch("/admin/live-stream/check", { method: "POST" }),
};
