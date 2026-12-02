/**
 * API игр-свиданий для проигрывателя (engine/player из пакета студии) и витрины.
 * Браузер ходит сюда через Next api-proxy: /api-proxy/games/...
 * Мост apps/web/public/quest-site.js переводит адреса проигрывателя /api/game/<id>/… на эти маршруты.
 */
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Logger,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import type { Request, Response } from "express";
import { OptionalJwtAuthGuard } from "../auth/guards/optional-jwt-auth.guard";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { S3Service } from "../s3/s3.service";
import { GamesService, GAME_ID, gameKey, type GameUser } from "./games.service";
import { checkMediaToken } from "./media-token";
import { GamesAiService, type AiTurnBody } from "./ai/games-ai.service";

const MIME: Record<string, string> = {
  webp: "image/webp",
  png: "image/png",
  jpg: "image/jpeg",
  mp4: "video/mp4",
  mp3: "audio/mpeg",
  json: "application/json; charset=utf-8",
};

/** Кто прислал запрос (для лимита живого ИИ у гостей): адрес из Next-прокси или соединения. */
function clientKey(req: Request): string {
  const fwd = req.headers["x-forwarded-for"];
  const ip = (Array.isArray(fwd) ? fwd[0] : fwd || "").split(",")[0].trim();
  return "ip:" + (ip || req.ip || "?");
}

// Общий лимитер API считает по IP, а все запросы приходят с одного адреса Next-прокси — для игр он
// делился бы на весь сайт. Поэтому игры его не используют; живой ИИ ограничен на игрока в GamesAiService.
@ApiTags("games")
@SkipThrottle()
@Controller("games")
export class GamesController {
  private readonly logger = new Logger(GamesController.name);

  constructor(
    private readonly games: GamesService,
    private readonly s3: S3Service,
    private readonly ai: GamesAiService,
  ) {}

  @ApiOperation({ summary: "Витрина игр-свиданий" })
  @Get()
  list() {
    return this.games.list();
  }

  @ApiOperation({ summary: "Данные проигрывателя: сценарий и адреса медиа (без Premium — только бесплатные главы)" })
  @UseGuards(OptionalJwtAuthGuard)
  @Get(":id/play")
  async play(@Param("id") id: string, @Query("lang") lang: string | undefined, @Req() req: Request, @Res() res: Response) {
    const user = (req.user as GameUser) || null;
    const data = await this.games.play(id, lang === "en" ? "en" : "ru", user);
    const ai = await this.ai.availableFor(user).catch(() => false);
    // ответ зависит от пользователя (полный / урезанный) — не кешировать на общих прокси
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ ...data, ai });
  }

  @ApiOperation({ summary: "«Свой текст» без ИИ: подобрать готовый ответ сцены по словам" })
  @Post(":id/hear")
  @HttpCode(200)
  hear(@Param("id") id: string, @Body() body: Record<string, unknown>) {
    return this.games.hear(id, body || {});
  }

  @ApiOperation({ summary: "«Свой текст» живым ИИ: один ход (ЖИВОЙ-ИИ.md). Не вышло — запасной путь по словам" })
  @UseGuards(OptionalJwtAuthGuard)
  @Post(":id/ai")
  @HttpCode(200)
  aiTurn(@Param("id") id: string, @Body() body: AiTurnBody, @Req() req: Request) {
    return this.ai.turn(id, body || {}, (req.user as GameUser) || null, clientKey(req));
  }

  @ApiOperation({ summary: "Живой финал: её последнее сообщение и разбор тренера" })
  @UseGuards(OptionalJwtAuthGuard)
  @Post(":id/final")
  @HttpCode(200)
  aiFinal(@Param("id") id: string, @Body() body: Record<string, unknown>, @Req() req: Request) {
    return this.ai.final(id, body || {}, (req.user as GameUser) || null, clientKey(req));
  }

  @ApiOperation({ summary: "Коллекция игрока (открытые кадры, финалы, секреты)" })
  @UseGuards(JwtAuthGuard)
  @Get(":id/progress")
  async progress(@Param("id") id: string, @Req() req: Request) {
    await this.games.game(id);
    return this.games.getProgress((req.user as GameUser).id, id);
  }

  @UseGuards(JwtAuthGuard)
  @Put(":id/progress")
  saveProgress(@Param("id") id: string, @Body() body: { collection?: unknown }, @Req() req: Request) {
    return this.games.saveProgress((req.user as GameUser).id, id, body?.collection);
  }

  @ApiOperation({ summary: "Файл игры (картинка, видео с Range, звук). Платные главы — только по подписи ?t=" })
  @Get(":id/m/:version/*")
  async media(
    @Param("id") id: string,
    @Param("version") version: string,
    @Query("t") token: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const path = String((req.params as Record<string, string>)[0] || "");
    if (!GAME_ID.test(id) || !/^v[a-z0-9]{4,40}$/.test(version)) throw new NotFoundException();
    if (!this.s3.isConfigured()) throw new ServiceUnavailableException("S3 is not configured");
    const signed = checkMediaToken(id, version, token);
    if (!(await this.games.mediaAllowed(id, version, path, signed))) {
      throw new ForbiddenException({ error: "GAME_MEDIA_LOCKED" });
    }

    const range = typeof req.headers.range === "string" ? req.headers.range : undefined;
    let obj;
    try {
      obj = await this.s3.getObjectRange(gameKey(id, version, path), range);
    } catch (e) {
      const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (err.$metadata?.httpStatusCode === 416 || err.name === "InvalidRange") {
        res.status(416).end();
        return;
      }
      if (err.name === "NoSuchKey" || err.$metadata?.httpStatusCode === 404) throw new NotFoundException();
      this.logger.warn(`games media ${id}/${version}/${path}: ${err.name}`);
      throw new ServiceUnavailableException();
    }

    const ext = path.split(".").pop()?.toLowerCase() || "";
    res.status(obj.contentRange ? 206 : 200);
    res.setHeader("Content-Type", MIME[ext] || obj.contentType || "application/octet-stream");
    res.setHeader("Accept-Ranges", "bytes");
    if (obj.contentRange) res.setHeader("Content-Range", obj.contentRange);
    if (obj.contentLength !== undefined) res.setHeader("Content-Length", String(obj.contentLength));
    if (obj.etag) res.setHeader("ETag", obj.etag);
    // версия в адресе → файл неизменен; платное кешируем только в браузере
    res.setHeader("Cache-Control", signed ? "private, max-age=31536000, immutable" : "public, max-age=31536000, immutable");
    obj.body.on("error", () => res.destroy());
    obj.body.pipe(res);
  }
}
