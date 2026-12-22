/** Контракты прямого эфира: REST /live/* и кадры WebSocket /live/ws. */

export const LIVE_WS_PATH = "/live/ws";
export const LIVE_PROTOCOL_VERSION = 1;
/** Сообщений в снимке hello и в странице истории по умолчанию. */
export const LIVE_HISTORY_LIMIT = 50;
/** Лимит длины ника в relay-kit. */
export const LIVE_MAX_NAME_CHARS = 32;

export type RelayState = "ok" | "unavailable" | "unknown";

export interface PlaybackDto {
  flvUrl: string;
  hlsUrl?: string;
}

export interface LiveCharacterDto {
  id: string;
  name: string;
  avatarUrl: string | null;
}

export interface LiveStatus {
  live: boolean;
  sessionId: string | null;
  startedAt: string | null;
  relay: RelayState;
}

export interface LiveChatLimits {
  maxChars: number;
  minIntervalMs: number;
}

export interface LiveCurrentDto extends LiveStatus {
  /** false — эфир не настроен на этом стенде, раздел скрыт. */
  enabled: boolean;
  character: LiveCharacterDto | null;
  playback: PlaybackDto | null;
  chatLimits: LiveChatLimits;
}

export interface LiveChatMessageDto {
  seq: number;
  id: string;
  userId: string;
  username: string;
  content: string;
  createdAt: string;
}

export interface LiveHistoryDto {
  sessionId: string | null;
  messages: LiveChatMessageDto[];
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

export interface LiveErrorFrame {
  type: "error";
  code: LiveErrorCode;
  clientMsgId?: string;
  retryAfterMs?: number;
}

export type LiveServerFrame =
  | ({ type: "hello"; protocol: number; history: LiveHistoryDto } & LiveCurrentDto)
  | { type: "auth.ok"; userId: string }
  | { type: "chat.message"; message: LiveChatMessageDto }
  | { type: "chat.ack"; clientMsgId: string; message: LiveChatMessageDto }
  | ({ type: "stream.status" } & LiveStatus)
  | LiveErrorFrame;
