/** HTTP-клиент внутреннего API relay-kit: статус эфира и доставка сообщений чата в Unity. */

import { Inject, Injectable, Logger } from "@nestjs/common";
import { LIVE_CONFIG, type LiveConfig } from "./live-stream.config";
import type { LiveChatMessageDto } from "./live-stream.types";

const TIMEOUT_MS = 3_000;
const DELIVERY_BACKOFF_MS = [0, 200, 1_000];

export type RelayStatus =
  | { ok: true; streams: { path: string; startedAt: string }[] }
  | { ok: false; reason: "unauthorized" | "http" | "invalid" | "network" };

@Injectable()
export class RelayClient {
  private readonly logger = new Logger(RelayClient.name);

  constructor(@Inject(LIVE_CONFIG) private readonly config: LiveConfig) {}

  async getStatus(): Promise<RelayStatus> {
    try {
      const res = await fetch(`${this.config.relayBaseUrl}/internal/status`, {
        headers: { "x-internal-token": this.config.relayToken },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status === 401) return { ok: false, reason: "unauthorized" };
      if (!res.ok) return { ok: false, reason: "http" };
      const body = (await res.json()) as { streams?: unknown } | null;
      if (!Array.isArray(body?.streams)) return { ok: false, reason: "invalid" };
      const streams = body.streams.filter(
        (s): s is { path: string; startedAt: string } =>
          typeof s?.path === "string" && typeof s?.startedAt === "string",
      );
      return { ok: true, streams };
    } catch {
      return { ok: false, reason: "network" };
    }
  }

  /** Три попытки; 4xx не повторяем. relay-kit дедуплицирует по id, повтор безопасен. */
  async sendChat(message: LiveChatMessageDto): Promise<boolean> {
    let failure = "";
    for (const delay of DELIVERY_BACKOFF_MS) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      try {
        const res = await fetch(`${this.config.relayBaseUrl}/internal/site-chat`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-internal-token": this.config.relayToken },
          body: JSON.stringify({
            id: message.id,
            viewerId: message.userId,
            username: message.username,
            content: message.content,
            timestamp: message.createdAt,
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (res.ok) return true;
        failure = `HTTP ${res.status}`;
        if (res.status < 500) break;
      } catch (err) {
        failure = (err as Error).message;
      }
    }
    this.logger.warn(`chat delivery failed: id=${message.id} ${failure}`);
    return false;
  }
}
