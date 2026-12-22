/**
 * Антифлуд чата эфира: пауза между сообщениями и лимит в минуту на пользователя,
 * лимит в минуту на IP. Скользящие окна в Redis — общие для всех инстансов API.
 */

import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "crypto";
import type Redis from "ioredis";
import { REDIS } from "../common/redis.constants";
import { LIVE_CONFIG, type LiveConfig } from "./live-stream.config";

const WINDOW_MS = 60_000;

/** Возвращает, сколько мс ждать; 0 — разрешено и учтено. Отказ не расходует лимит. */
const SCRIPT = `
local now, window = tonumber(ARGV[1]), tonumber(ARGV[2])
local retry = 0
local limits = { tonumber(ARGV[4]), tonumber(ARGV[5]) }
for i = 1, 2 do
  redis.call("zremrangebyscore", KEYS[i], "-inf", now - window)
  if redis.call("zcard", KEYS[i]) >= limits[i] then
    local oldest = redis.call("zrange", KEYS[i], 0, 0, "WITHSCORES")
    retry = math.max(retry, window - (now - tonumber(oldest[2])))
  end
end
local last = redis.call("zrevrange", KEYS[1], 0, 0, "WITHSCORES")
if last[2] then
  retry = math.max(retry, tonumber(ARGV[3]) - (now - tonumber(last[2])))
end
if retry > 0 then return math.ceil(retry) end
for i = 1, 2 do
  redis.call("zadd", KEYS[i], now, ARGV[6])
  redis.call("pexpire", KEYS[i], window)
end
return 0`;

@Injectable()
export class LiveChatLimiter {
  constructor(
    @Inject(LIVE_CONFIG) private readonly config: LiveConfig,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** @returns 0, если можно отправлять, иначе — через сколько мс повторить */
  async hit(userId: string, ip: string, nowMs = Date.now()): Promise<number> {
    const { minIntervalMs, maxPerMin, ipMaxPerMin } = this.config.chat;
    const retry = await this.redis.eval(
      SCRIPT,
      2,
      `live-chat:user:${userId}`,
      `live-chat:ip:${ip}`,
      nowMs,
      WINDOW_MS,
      minIntervalMs,
      maxPerMin,
      ipMaxPerMin,
      randomUUID(),
    );
    return Number(retry);
  }
}
