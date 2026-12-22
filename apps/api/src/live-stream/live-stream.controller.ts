/** Публичное чтение прямого эфира. Отправка сообщений — только через WebSocket /live/ws. */

import { BadRequestException, Controller, Get, Header, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";
import { LiveChatService } from "./live-chat.service";

/** Верхняя граница Postgres INTEGER: seq больше не бывает. */
const MAX_SEQ = 2_147_483_647;

export class LiveHistoryQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(MAX_SEQ)
  before?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(MAX_SEQ)
  after?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit?: number;
}

@ApiTags("live")
@Controller("live")
export class LiveStreamController {
  constructor(private readonly chat: LiveChatService) {}

  /** Статус опрашивает меню сайта у каждого посетителя, ответ — из памяти. */
  @Get("current")
  @SkipThrottle()
  @Header("Cache-Control", "no-store")
  current() {
    return this.chat.current();
  }

  @Get("chat/messages")
  @Header("Cache-Control", "no-store")
  messages(@Query() query: LiveHistoryQuery) {
    if (query.before !== undefined && query.after !== undefined) {
      throw new BadRequestException("before and after are mutually exclusive");
    }
    return this.chat.history({
      before: query.before === undefined ? undefined : Number(query.before),
      after: query.after === undefined ? undefined : Number(query.after),
      limit: query.limit === undefined ? undefined : Number(query.limit),
    });
  }
}
