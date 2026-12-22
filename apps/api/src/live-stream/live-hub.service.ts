/**
 * Рассылка кадров подключённым зрителям. Сообщения чата идут через Redis pub/sub,
 * чтобы их получили зрители на всех инстансах API.
 */

import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import type Redis from "ioredis";
import { REDIS } from "../common/redis.constants";
import type { LiveChatMessageDto, LiveServerFrame } from "./live-stream.types";

const CHANNEL = "live-stream:chat";

export type LiveClientSend = (frame: LiveServerFrame) => void;

@Injectable()
export class LiveHubService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LiveHubService.name);
  private readonly clients = new Set<LiveClientSend>();
  private subscriber: Redis | null = null;

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  onModuleInit() {
    // Подписка переводит соединение в особый режим — нужно отдельное.
    const subscriber = this.redis.duplicate({ maxRetriesPerRequest: null });
    this.subscriber = subscriber;
    subscriber.on("error", (err) => this.logger.warn(`redis subscriber: ${err.message}`));
    subscriber.on("message", (_channel, raw) => {
      this.broadcast({ type: "chat.message", message: JSON.parse(raw) as LiveChatMessageDto });
    });
    subscriber.subscribe(CHANNEL).catch((err) => this.logger.error(`subscribe failed: ${err.message}`));
  }

  onModuleDestroy() {
    this.subscriber?.disconnect();
  }

  get size(): number {
    return this.clients.size;
  }

  add(send: LiveClientSend): () => void {
    this.clients.add(send);
    return () => this.clients.delete(send);
  }

  /** Только зрителям этого инстанса. */
  broadcast(frame: LiveServerFrame): void {
    for (const send of this.clients) send(frame);
  }

  /** Зрителям всех инстансов. */
  async publishMessage(message: LiveChatMessageDto): Promise<void> {
    await this.redis.publish(CHANNEL, JSON.stringify(message));
  }
}
