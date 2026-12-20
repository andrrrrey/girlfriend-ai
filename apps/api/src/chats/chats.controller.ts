/**
 * @file chats.controller.ts
 * @description NestJS-контроллер для управления чатами и сообщениями.
 * Handles all chat session CRUD and AI-driven messaging routes.
 *
 * Все маршруты защищены JWT-аутентификацией (JwtAuthGuard).
 * Пользователь определяется из JWT-токена через req.user.id.
 *
 * ─── Список маршрутов ────────────────────────────────────────────────────────
 *
 *  Chat CRUD:
 *    POST   /chats                              — Создать новую сессию чата с персонажем
 *    GET    /chats                              — Список чатов пользователя (cursor pagination)
 *    GET    /chats/:id                          — Получить конкретный чат
 *    PATCH  /chats/:id                          — Обновить заголовок чата
 *    DELETE /chats/:id                          — Мягкое удаление чата (soft delete)
 *    POST   /chats/:id/reset                    — Сброс чата: очистить историю, чат остаётся
 *    GET    /chats/:id/gallery                  — Фото персонажа, сгенерированные в чате
 *
 *  Messages:
 *    GET    /chats/:id/messages                 — Список сообщений чата (cursor pagination)
 *    POST   /chats/:id/messages                 — Отправить сообщение → AI-ответ (SSE stream)
 *    DELETE /chats/:id/messages/:msgId          — Мягкое удаление сообщения
 *    PATCH  /chats/:id/messages/:msgId          — Редактировать сообщение + перегенерация AI (SSE)
 *
 *  Voice & TTS:
 *    POST   /chats/:id/voice                    — Голосовое сообщение: аудио → STT → AI-ответ (SSE)
 *    POST   /chats/:id/messages/:msgId/tts      — Генерация TTS для сообщения (ElevenLabs → S3)
 *
 *  Message actions:
 *    POST   /chats/:id/messages/:msgId/copy     — Записать событие копирования сообщения (аудит)
 *    POST   /chats/:id/messages/:msgId/regenerate — Перегенерировать AI-ответ (SSE stream)
 *
 *  Media:
 *    POST   /chats/:id/photo                    — Фото персонажа (поза/детали) → генерация в диалоге
 *    POST   /chats/:id/media/confirm            — Подтвердить цену медиа, предложенного в ответ на просьбу
 *    POST   /chats/:id/messages/:msgId/media-regenerate — Перегенерировать фото/видео из ленты
 *
 * ─── SSE-формат стриминга ────────────────────────────────────────────────────
 *
 *  Все SSE-эндпоинты возвращают поток в формате text/event-stream:
 *    data: {"content": "..."}\n\n        — фрагмент ответа ассистента
 *    data: {"usage": {"totalTokens": N}}\n\n — финальная статистика токенов
 *    data: [DONE]\n\n                    — маркер завершения стрима
 *
 *  Эндпоинт /voice дополнительно отправляет первым событием:
 *    data: {"transcription": "..."}\n\n  — распознанный текст голосового сообщения
 *
 *  Если пользователь просит фото/видео (роутер намерений), до ответа приходит:
 *    data: {"media": {"status": "pending"|"confirm"|"rejected", "kind": "image"|"video", ...}}\n\n
 *  Готовое медиасообщение сервер добавляет в диалог сам по завершении генерации.
 *
 * ─── Единое ядро ─────────────────────────────────────────────────────────────
 *
 *  Отправка, голос, приветствие, правка и перегенерация выполняются в
 *  ConversationEngine (общем для сайта, Telegram и системных вызовов);
 *  контроллер — тонкий адаптер: DTO → ядро → SSE (pipeSse).
 *  - Параллельная операция в том же чате → HTTP 409 { error: "CHAT_BUSY" }
 *  - Повтор отправки с тем же clientMessageId не создаёт дубль сообщения
 *
 * ─── Ограничения demo/free пользователей ────────────────────────────────────
 *
 *  - Бесплатный тариф: не более 20 сообщений в сутки (HTTP 429 при превышении)
 *  - Голосовые функции (STT, TTS) полностью заблокированы для бесплатных пользователей
 *    (HTTP 403 с кодом DEMO_FEATURE_BLOCKED)
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { SkipThrottle } from "@nestjs/throttler";
import { randomUUID } from "crypto";
import { ApiTags, ApiOperation, ApiBearerAuth, ApiParam, ApiQuery } from "@nestjs/swagger";
import { Response } from "express";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { DemoService } from "../demo/demo.service";
import { S3Service } from "../s3/s3.service";
import { ChatsService } from "./chats.service";
import { AnalyticsService } from "../analytics/analytics.service";
import { CreateChatDto } from "./dto/create-chat.dto";
import { EditMessageDto } from "./dto/edit-message.dto";
import { GreetingDto } from "./dto/greeting.dto";
import { SendMessageDto } from "./dto/send-message.dto";
import { UpdateChatDto } from "./dto/update-chat.dto";
import { ProactiveToggleDto } from "./dto/proactive-toggle.dto";
import { ChatPhotoDto, ConfirmMediaDto, RegenerateMediaDto } from "./dto/chat-media.dto";
import { ChatMediaService } from "../conversation/chat-media.service";
import { ChatEventsService } from "./chat-events.service";
import { parseGenerationSpec } from "../generation/prompt/generation-spec";
import { ConversationEngine } from "../conversation/conversation.engine";
import { AiServiceError } from "../conversation/ai-client";
import { TtsAdapter, TtsError, TtsResult } from "../conversation/tts.adapter";
import type { ConversationActor, EngineEvent } from "../conversation/conversation.types";
import { WalletService } from "../billing/wallet.service";
import { ChatSettingsService, VOICE_SAMPLE_TEXT } from "./chat-settings.service";
import { LegalService } from "../legal/legal.service";
import { BackstoryAssistDto, ChatSettingsDto } from "./dto/chat-settings.dto";
import { normalizeChatSettings } from "./chat-settings";

/** Образцы голосов: `${voiceId}:${lang}` → ключ S3 (живёт до перезапуска). */
const voiceSampleCache = new Map<string, string>();

/** Пользователь из JWT → участник диалога для ядра. */
function toActor(user: any): ConversationActor {
  return {
    id: user.id,
    subscription: user.subscription,
    contentMode: user.contentMode,
    isAdult: user.isAdult,
  };
}

/**
 * Отмена генерации при закрытии соединения клиентом (кнопка «стоп», уход со страницы).
 * Слушаем res, а не req: у req событие close приходит уже после чтения тела запроса.
 */
function abortOnClientClose(res: Response): AbortController {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller;
}

/**
 * Превращает поток событий ядра в SSE-ответ (формат не изменился):
 *   data: {"transcription": "..."}  — только голос, первым событием
 *   data: {"content": "..."}        — фрагменты ответа
 *   data: {"done": true, "usage": {...}}
 *   data: [DONE]
 *
 * Заголовки SSE отправляются только с первым событием модели: до этого любую
 * ошибку (лимит, занятый диалог, ошибка AI-сервиса) можно вернуть обычным
 * HTTP-ответом с кодом — как и раньше.
 *
 * @param fallbackError — тело ответа 500 для непредвиденных ошибок до начала стрима
 *                        (без него ошибка уходит в глобальный exception filter)
 */
async function pipeSse(
  res: Response,
  events: AsyncIterable<EngineEvent>,
  fallbackError?: (err: Error) => Record<string, unknown>,
): Promise<void> {
  const pending: string[] = [];
  let started = false;
  const write = (chunk: string) => {
    if (!res.writableEnded && !res.destroyed) res.write(chunk);
  };
  const start = () => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    // Отключаем буферизацию nginx/proxy для немедленной доставки каждого чанка клиенту
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    started = true;
    for (const chunk of pending) write(chunk);
  };

  try {
    for await (const event of events) {
      if (event.type === "transcription") {
        const line = `data: ${JSON.stringify({ transcription: event.text })}\n\n`;
        if (started) write(line);
        else pending.push(line);
        continue;
      }
      if (!started) start();
      if (event.type === "llm") write(`data: ${JSON.stringify(event.data)}\n\n`);
      if (event.type === "media") {
        const { type: _type, ...media } = event;
        write(`data: ${JSON.stringify({ media })}\n\n`);
      }
    }
    if (!started) start();
    write("data: [DONE]\n\n");
    res.end();
  } catch (err: any) {
    if (!started && !res.headersSent) {
      if (err instanceof AiServiceError) {
        res.status(err.status).json(err.body);
        return;
      }
      if (err instanceof HttpException || !fallbackError) throw err;
      res.status(500).json(fallbackError(err));
      return;
    }
    // Ошибка посреди стрима — сообщаем в потоке и закрываем.
    write(`data: ${JSON.stringify({ error: err?.message || "Stream failed" })}\n\n`);
    res.end();
  }
}

/**
 * Контроллер для управления чатами и сообщениями AI-персонажей.
 *
 * Обеспечивает полный жизненный цикл чата:
 * 1. CRUD-операции над сессиями чатов (создание, список, обновление, удаление)
 * 2. Получение истории сообщений с cursor-пагинацией
 * 3. Отправку текстовых и голосовых сообщений с AI-ответом через SSE-стриминг
 * 4. Генерацию TTS-аудио для сообщений персонажа
 * 5. Редактирование и перегенерацию сообщений с cascade-удалением последующих
 * 6. Аудит-лог событий копирования сообщений
 *
 * Все операции требуют аутентификации через JWT Bearer-токен.
 * Проверка владельца ресурса выполняется в ChatsService (ForbiddenException при нарушении).
 *
 * @see ChatsService — бизнес-логика и работа с базой данных
 * @see DemoService  — проверка лимитов бесплатных пользователей
 */
@ApiTags("chats")
@ApiBearerAuth()
@Controller("chats")
@UseGuards(JwtAuthGuard)
export class ChatsController {
  constructor(
    private readonly chatsService: ChatsService,
    private readonly demoService: DemoService,
    private readonly s3Service: S3Service,
    private readonly analytics: AnalyticsService,
    private readonly engine: ConversationEngine,
    private readonly tts: TtsAdapter,
    private readonly wallet: WalletService,
    private readonly chatMedia: ChatMediaService,
    private readonly chatEvents: ChatEventsService,
    private readonly chatSettings: ChatSettingsService,
    private readonly legal: LegalService,
  ) {}

  /**
   * Явное согласие на обработку чувствительных данных (GDPR ст. 9) нужно до первой
   * отправки сообщения в AI-чат; без него зависимая функция не работает.
   * Возвращает false и отвечает 403, если согласия нет.
   */
  private async requireSensitiveConsent(req: any, res: Response): Promise<boolean> {
    if (await this.legal.hasSensitiveConsent(req.user.id)) return true;
    res.status(403).json({
      error: "SENSITIVE_CONSENT_REQUIRED",
      message: "Explicit consent to sensitive data processing is required to use AI chat",
    });
    return false;
  }

  /**
   * События чата в реальном времени (SSE): новое сообщение в диалоге — из
   * Telegram, готовое фото/видео, ответ персонажа. Клиент по событию перечитывает
   * ленту. Раз в 25 секунд — комментарий-heartbeat, чтобы прокси не рвали соединение.
   *
   *   data: {"type":"message","messageId":"…","role":"assistant","messageType":"text","source":"telegram"}
   */
  @ApiOperation({ summary: "Realtime chat events (SSE)" })
  @SkipThrottle()
  @Get(":id/events")
  async events(@Req() req: any, @Res() res: Response, @Param("id") chatId: string) {
    const chat = await this.chatsService.getChat(chatId, req.user.id);
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    res.write(": connected\n\n");

    const unsubscribe = this.chatEvents.subscribe(chat.id, (event) => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
    });
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(": ping\n\n");
    }, 25_000);
    res.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  }

  /**
   * Создаёт новую сессию чата с указанным персонажем.
   * Creates a new chat session with the specified AI character.
   *
   * Персонаж должен существовать и не быть мягко удалён.
   * Если заголовок не передан, автоматически присваивается "Chat with {name}".
   *
   * @param req     — объект запроса Express; req.user.id — ID аутентифицированного пользователя
   * @param dto     — тело запроса: { characterId: UUID, title?: string }
   * @returns       ChatSession с полями id, title, characterId, createdAt и вложенным character
   * @throws 404    если персонаж не найден или удалён
   */
  @ApiOperation({ summary: "Create a new chat session with a character" })
  @Post()
  async createChat(@Req() req: any, @Body() dto: CreateChatDto) {
    await this.demoService.checkChatSessionCreation(req.user.id, req.user.subscription);
    const chat = await this.chatsService.createChat(req.user.id, dto.characterId, dto.title);
    this.analytics.capture(req.user.id, "chat_started", { character_id: dto.characterId });
    return chat;
  }

  /**
   * Возвращает список чатов текущего пользователя с cursor-пагинацией.
   * Returns a paginated list of the current user's chat sessions.
   *
   * Сортировка: по времени последнего сообщения (lastMessageAt DESC).
   * Чаты без сообщений располагаются в конце.
   * Каждый элемент включает краткую информацию о персонаже и превью последнего сообщения.
   *
   * @param req     — req.user.id — ID текущего пользователя
   * @param cursor  — (опционально) ID последнего чата из предыдущей страницы для продолжения пагинации
   * @param limit   — (опционально) размер страницы, по умолчанию 20
   * @returns       { items: ChatSession[], nextCursor: string | null }
   *                nextCursor === null означает последнюю страницу
   */
  @ApiOperation({ summary: "List user chats with pagination" })
  @ApiQuery({ name: "cursor", required: false })
  @ApiQuery({ name: "limit", required: false })
  @Get()
  async listChats(
    @Req() req: any,
    @Query("cursor") cursor?: string,
    @Query("limit") limit?: string,
  ) {
    return this.chatsService.getUserChats(
      req.user.id,
      cursor,
      limit ? parseInt(limit, 10) : undefined,
    );
  }

  // ─── Настройки персонажа под чат ─────────────────────────────

  /**
   * Образец голоса для выбора в настройках чата: короткая фраза на языке
   * пользователя. Кэшируется на процесс (ключ S3), кредиты не списываются.
   */
  @ApiOperation({ summary: "Voice sample for chat settings (audio)" })
  @Get("voice-sample")
  async voiceSample(@Res() res: Response, @Query("voiceId") voiceId?: string, @Query("lang") lang?: string) {
    const language = lang && VOICE_SAMPLE_TEXT[lang] ? lang : "en";
    if (!voiceId || !(await this.chatsService.isActiveVoice(voiceId))) {
      res.status(404).json({ error: "Voice not found" });
      return;
    }
    const cacheKey = `${voiceId}:${language}`;
    try {
      let key = voiceSampleCache.get(cacheKey);
      if (!key) {
        const result = await this.tts.synthesize(VOICE_SAMPLE_TEXT[language]!, voiceId);
        if (result.kind === "binary") {
          res.setHeader("Content-Type", "audio/mpeg");
          res.setHeader("Cache-Control", "private, max-age=86400");
          res.send(result.buffer);
          return;
        }
        key = result.key;
        voiceSampleCache.set(cacheKey, key);
      }
      const { body, contentType } = await this.s3Service.getObject(key);
      res.setHeader("Content-Type", contentType || "audio/mpeg");
      res.setHeader("Cache-Control", "private, max-age=86400");
      body.pipe(res);
    } catch (err: any) {
      voiceSampleCache.delete(cacheKey);
      if (!res.headersSent) res.status(502).json({ error: "Voice sample failed", details: err?.message });
    }
  }

  /** Настройки персонажа в этом чате ({} — как в карточке персонажа). */
  @ApiOperation({ summary: "Get per-chat character settings" })
  @Get(":id/settings")
  async getSettings(@Req() req: any, @Param("id") id: string) {
    return this.chatSettings.get(id, req.user.id);
  }

  /**
   * Сохраняет настройки персонажа только для этого чата. Свободный текст
   * проходит ту же проверку на запрещённое, что и генерация (400 PROMPT_FORBIDDEN).
   */
  @ApiOperation({ summary: "Save per-chat character settings" })
  @Put(":id/settings")
  async saveSettings(@Req() req: any, @Param("id") id: string, @Body() dto: ChatSettingsDto) {
    return this.chatSettings.save(id, toActor(req.user), dto);
  }

  /** «Вернуть как было» — сброс к исходному персонажу. */
  @ApiOperation({ summary: "Reset per-chat character settings" })
  @Delete(":id/settings")
  @HttpCode(HttpStatus.NO_CONTENT)
  async resetSettings(@Req() req: any, @Param("id") id: string) {
    await this.chatSettings.reset(id, req.user.id);
  }

  /** «Придумать за меня»: разворачивает 1–2 фразы в предысторию (не сохраняет). */
  @ApiOperation({ summary: "Expand an idea into a backstory" })
  @Post(":id/settings/backstory-assist")
  async assistBackstory(@Req() req: any, @Param("id") id: string, @Body() dto: BackstoryAssistDto) {
    const backstory = await this.chatSettings.assistBackstory(id, toActor(req.user), dto.idea, dto.lang ?? "en");
    return { backstory };
  }

  /**
   * Возвращает полную информацию о конкретном чате.
   * Returns details of a specific chat session.
   *
   * Включает данные персонажа, необходимые для отображения интерфейса чата
   * (имя, аватар, voiceId для TTS).
   *
   * @param req     — req.user.id — ID текущего пользователя (проверка доступа)
   * @param id      — UUID чата
   * @returns       ChatSession с вложенным character { id, name, avatarUrl, voiceId }
   * @throws 404    если чат не найден или мягко удалён
   * @throws 403    если чат принадлежит другому пользователю
   */
  @ApiOperation({ summary: "Get a specific chat session" })
  @Get(":id")
  async getChat(@Req() req: any, @Param("id") id: string) {
    return this.chatsService.getChat(id, req.user.id);
  }

  /**
   * Обновляет заголовок чата.
   * Updates the title of a chat session.
   *
   * @param req     — req.user.id — ID текущего пользователя
   * @param id      — UUID чата
   * @param dto     — тело запроса: { title?: string }
   * @returns       обновлённый ChatSession
   * @throws 404    если чат не найден
   * @throws 403    если чат принадлежит другому пользователю
   */
  @ApiOperation({ summary: "Update chat title" })
  @Patch(":id")
  async updateChat(
    @Req() req: any,
    @Param("id") id: string,
    @Body() dto: UpdateChatDto,
  ) {
    return this.chatsService.updateChat(id, req.user.id, dto);
  }

  /**
   * Мягко удаляет чат (soft delete).
   * Soft-deletes a chat session by setting deletedAt and isActive=false.
   *
   * Данные физически остаются в базе данных — устанавливается deletedAt = now().
   * Сообщения чата также перестают отображаться через API.
   * Возвращает HTTP 204 No Content при успехе.
   *
   * @param req     — req.user.id — ID текущего пользователя
   * @param id      — UUID чата для удаления
   * @returns       void (HTTP 204)
   * @throws 404    если чат не найден
   * @throws 403    если чат принадлежит другому пользователю
   */
  @ApiOperation({ summary: "Soft delete a chat" })
  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteChat(@Req() req: any, @Param("id") id: string) {
    await this.chatsService.deleteChat(id, req.user.id);
  }

  /**
   * Сбрасывает чат: очищает всю историю сообщений, сам чат остаётся в списке.
   * Фото из чата остаются в галерее персонажа. Возвращает HTTP 204.
   *
   * @throws 404    если чат не найден
   * @throws 403    если чат принадлежит другому пользователю
   */
  /** Отмечает чат прочитанным (сбрасывает бейдж непрочитанных). */
  @ApiOperation({ summary: "Mark chat as read" })
  @Post(":id/read")
  @HttpCode(HttpStatus.NO_CONTENT)
  async markRead(@Req() req: any, @Param("id") id: string) {
    await this.chatsService.markRead(id, req.user.id);
  }

  /** Вкл/выкл сообщения персонажа первой в этом чате. Тело: { enabled: boolean }. */
  @ApiOperation({ summary: "Enable/disable proactive messages in the chat" })
  @Post(":id/proactive")
  @HttpCode(HttpStatus.NO_CONTENT)
  async setProactive(@Req() req: any, @Param("id") id: string, @Body() dto: ProactiveToggleDto) {
    await this.chatsService.setProactive(id, req.user.id, dto.enabled);
  }

  @ApiOperation({ summary: "Reset chat: clear message history, keep the chat" })
  @Post(":id/reset")
  @HttpCode(HttpStatus.NO_CONTENT)
  async resetChat(@Req() req: any, @Param("id") id: string) {
    await this.chatsService.resetChat(id, req.user.id);
  }

  /**
   * Галерея персонажа в чате: фото, сгенерированные в этом чате,
   * включая скрытые сбросом чата. Аватар персонажа сюда не входит.
   *
   * @returns       { id, content, mediaUrl, createdAt }[] (старые → новые)
   */
  @ApiOperation({ summary: "List images generated in the chat (character gallery)" })
  @Get(":id/gallery")
  async getGallery(@Req() req: any, @Param("id") id: string) {
    return this.chatsService.getGallery(id, req.user.id);
  }

  /**
   * Возвращает сообщения чата с cursor-пагинацией.
   * Returns chat messages with cursor-based pagination (supports infinite scroll / load more).
   *
   * Сообщения возвращаются в хронологическом порядке (старые → новые).
   * Пагинация направлена "вглубь истории": cursor указывает на самое старое сообщение
   * текущей страницы; nextCursor — для загрузки ещё более ранних сообщений.
   *
   * @param req     — req.user.id — ID текущего пользователя
   * @param id      — UUID чата
   * @param cursor  — (опционально) ID сообщения: вернуть сообщения, предшествующие этому
   * @param limit   — (опционально) размер страницы, по умолчанию 50
   * @returns       { items: Message[], nextCursor: string | null }
   * @throws 404    если чат не найден
   * @throws 403    если чат принадлежит другому пользователю
   */
  @ApiOperation({ summary: "Get chat messages with cursor pagination" })
  @ApiQuery({ name: "cursor", required: false })
  @ApiQuery({ name: "limit", required: false })
  @Get(":id/messages")
  async getMessages(
    @Req() req: any,
    @Param("id") id: string,
    @Query("cursor") cursor?: string,
    @Query("limit") limit?: string,
  ) {
    return this.chatsService.getMessages(
      id,
      req.user.id,
      cursor,
      limit ? parseInt(limit, 10) : undefined,
    );
  }

  /**
   * Отправляет текстовое сообщение и возвращает AI-ответ в виде SSE-стрима.
   * Sends a user message and streams the AI character's response via Server-Sent Events.
   *
   * Логика — ConversationEngine.handleUserText: проверка лимита, сохранение
   * сообщения пользователя, запрос к модели с историей, атомарная фиксация ответа
   * ассистента вместе с AiJob, UsageLog и событием outbox.
   *
   * Повтор с тем же clientMessageId возвращает уже сохранённый ответ (без дубля).
   * Если клиент закрыл соединение, генерация отменяется; частичный ответ (если
   * успел прийти) сохраняется со статусом failed.
   *
   * SSE-формат ответа (Content-Type: text/event-stream):
   *   data: {"content": "Привет"}\n\n
   *   data: {"content": "!"}\n\n
   *   data: {"usage": {"totalTokens": 42}}\n\n
   *   data: [DONE]\n\n
   *
   * @param req     — req.user.id / req.user.subscription — данные JWT-пользователя
   * @param res     — объект ответа Express (используется напрямую для SSE и raw proxy)
   * @param id      — UUID чата
   * @param dto     — тело запроса: { content: string, clientMessageId?: string }
   * @returns       SSE-поток (text/event-stream) с фрагментами ответа ассистента
   * @throws 429    если превышен дневной лимит сообщений (free tier)
   * @throws 404    если чат не найден
   * @throws 403    если чат принадлежит другому пользователю
   * @throws 409    если в чате уже идёт генерация ответа (CHAT_BUSY)
   * @throws 502    если AI-сервис недоступен или вернул ошибку
   */
  @ApiOperation({ summary: "Send a message and get streaming AI response (SSE)" })
  @Post(":id/messages")
  async sendMessage(
    @Req() req: any,
    @Res() res: Response,
    @Param("id") id: string,
    @Body() dto: SendMessageDto,
  ) {
    if (!(await this.requireSensitiveConsent(req, res))) return;
    const abort = abortOnClientClose(res);
    await pipeSse(
      res,
      this.engine.handleUserText({
        chatId: id,
        actor: toActor(req.user),
        content: dto.content,
        clientMessageId: dto.clientMessageId,
        source: "web",
        signal: abort.signal,
      }),
    );
  }

  // ─── First greeting: character opens the conversation (streamed) ───

  /**
   * Генерирует первое приветственное сообщение персонажа для ПУСТОГО чата.
   *
   * Персонаж пишет первым — короткое приветствие «в образе» по своему промпту.
   * Скрытый kickoff-запрос к LLM не сохраняется как сообщение пользователя;
   * сохраняется только ответ ассистента. Если в чате уже есть сообщения —
   * приветствие не генерируется (идемпотентность).
   *
   * @returns SSE-поток (text/event-stream) с фрагментами приветствия.
   */
  @ApiOperation({ summary: "Generate the character's first greeting for an empty chat (SSE)" })
  @Post(":id/greeting")
  async greeting(
    @Req() req: any,
    @Res() res: Response,
    @Param("id") id: string,
    @Body() dto: GreetingDto,
  ) {
    const abort = abortOnClientClose(res);
    await pipeSse(
      res,
      this.engine.greet({ chatId: id, actor: toActor(req.user), lang: dto.lang, source: "web", signal: abort.signal }),
    );
  }

  // ─── Voice message: upload audio → STT → AI response (streamed) ───

  /**
   * Обрабатывает голосовое сообщение: аудио → STT → AI-ответ (SSE).
   * Processes a voice message: uploads audio, transcribes via Whisper STT,
   * then streams an AI character response via Server-Sent Events.
   *
   * Доступно только для платных пользователей. Бесплатный тариф получает HTTP 403.
   *
   * Последовательность выполнения:
   *  1. Проверяется что аудиофайл приложен (400 если нет)
   *  2. Проверяется доступность голосовых функций (DemoService → 403 для free)
   *  3. Аудиофайл (WebM/MP3/WAV, до 25 МБ) отправляется в AI-сервис как multipart/form-data
   *  4. AI-сервис выполняет STT через OpenAI Whisper, возвращает транскрипцию
   *  5. Транскрибированный текст сохраняется как сообщение пользователя с type="audio"
   *  6. Записывается UsageLog с action="stt"
   *  7. Запрашивается история сообщений для контекста LLM
   *  8. AI-сервис генерирует ответ (SSE), поток проксируется клиенту
   *  9. Первым SSE-событием отправляется транскрипция для немедленного отображения на фронте:
   *       data: {"transcription": "Привет, как дела?"}\n\n
   * 10. Далее следуют фрагменты ответа ассистента (стандартный SSE-формат)
   * 11. После завершения: сохраняется ответ, обновляются AiJob и UsageLog
   *
   * Ограничение файла: 25 МБ (настроено в FileInterceptor limits).
   * Поддерживаемые форматы: любые, поддерживаемые OpenAI Whisper (webm, mp3, wav, m4a и др.).
   *
   * SSE-формат ответа (Content-Type: text/event-stream):
   *   data: {"transcription": "текст голоса"}\n\n   ← первым всегда
   *   data: {"content": "Привет!"}\n\n               ← фрагменты ответа AI
   *   data: {"usage": {"totalTokens": 55}}\n\n
   *   data: [DONE]\n\n
   *
   * @param req     — req.user.id / req.user.subscription — данные JWT-пользователя
   * @param res     — объект ответа Express (используется напрямую для SSE)
   * @param id      — UUID чата
   * @param file    — загруженный аудиофайл (поле "audio" в multipart/form-data)
   *                  { buffer: Buffer, mimetype: string, originalname: string }
   * @returns       SSE-поток с транскрипцией и ответом ассистента
   * @throws 400    если аудиофайл не приложен или не удалось транскрибировать
   * @throws 403    если подписка не позволяет использовать голосовые функции (free tier)
   * @throws 404    если чат не найден
   * @throws 502    если STT или AI-сервис вернул ошибку
   * @throws 500    при неожиданной ошибке обработки
   */
  @ApiOperation({ summary: "Send voice message: audio → STT → AI response (SSE)" })
  @Post(":id/voice")
  @UseInterceptors(FileInterceptor("audio", { limits: { fileSize: 25 * 1024 * 1024 } }))
  async sendVoiceMessage(
    @Req() req: any,
    @Res() res: Response,
    @Param("id") id: string,
    @UploadedFile() file: { buffer: Buffer; mimetype: string; originalname: string },
  ) {
    if (!file) {
      res.status(400).json({ error: "Audio file is required" });
      return;
    }
    if (!(await this.requireSensitiveConsent(req, res))) return;

    const abort = abortOnClientClose(res);
    // multipart-поля приходят строками в req.body (DTO для multipart не используется)
    const language = typeof req.body?.language === "string" ? req.body.language : undefined;
    const clientMessageId =
      typeof req.body?.clientMessageId === "string" ? req.body.clientMessageId.slice(0, 100) : undefined;

    await pipeSse(
      res,
      this.engine.handleUserVoice({
        chatId: id,
        actor: toActor(req.user),
        audio: file,
        language,
        clientMessageId,
        source: "web",
        signal: abort.signal,
      }),
      (err) => ({ error: "Voice processing failed", details: err.message }),
    );
  }

  // ─── TTS: generate speech for a message via ElevenLabs → S3 ────────

  /**
   * Генерирует TTS-аудио для текстового сообщения через ElevenLabs.
   * Generates Text-to-Speech audio for a chat message using ElevenLabs API.
   *
   * Доступно только для платных пользователей (бесплатный тариф → HTTP 403).
   *
   * Для генерации используется voiceId из профиля персонажа чата (если задан).
   * AI-сервис сначала пытается сохранить аудио в S3 и вернуть URL;
   * если S3 не сконфигурирован — возвращает бинарные данные напрямую.
   *
   * Логика обработки ответа от AI-сервиса:
   *  - Если Content-Type: application/json → JSON с { url, key } (S3-путь к файлу)
   *    Клиент должен использовать url для воспроизведения через <audio src="url">
   *  - Если Content-Type: audio/mpeg (или иной audio/*) → бинарные данные MP3
   *    Возвращается напрямую как audio/mpeg (fallback когда S3 не настроен)
   *
   * @param req     — req.user.id / req.user.subscription — данные JWT-пользователя
   * @param res     — объект ответа Express (используется напрямую для передачи бинарных данных)
   * @param chatId  — UUID чата (для проверки доступа и получения voiceId персонажа)
   * @param msgId   — UUID сообщения, для которого генерируется аудио
   * @returns       JSON { url: string, key: string } (S3) или binary audio/mpeg (fallback)
   * @throws 403    если подписка не позволяет использовать TTS (free tier)
   * @throws 404    если чат или сообщение не найдено
   * @throws 502    если TTS-сервис вернул ошибку
   * @throws 500    при неожиданной ошибке обработки
   */
  @ApiOperation({ summary: "Generate TTS audio for a message. Returns URL (S3) or binary fallback" })
  @Post(":id/messages/:msgId/tts")
  async messageTTS(
    @Req() req: any,
    @Res() res: Response,
    @Param("id") chatId: string,
    @Param("msgId") msgId: string,
  ) {
    try {
      const chat = await this.chatsService.getChat(chatId, req.user.id);
      const message = await this.chatsService.getMessage(msgId, chatId, req.user.id);

      // Голос из настроек этого чата важнее голоса персонажа.
      const voiceId = normalizeChatSettings(chat.settings).voiceId || chat.character?.voiceId || undefined;

      // Резерв кредитов под озвучку (по числу символов); списание — после успешного синтеза.
      const reservation = await this.wallet.reserveOperation(
        req.user.id,
        { kind: "tts", characters: message.content.length },
        `tts:${randomUUID()}`,
      );

      let result: TtsResult;
      try {
        result = await this.tts.synthesize(message.content, voiceId);
      } catch (err) {
        if (reservation) await this.wallet.release(reservation.operationKey, "tts_failed").catch(() => false);
        if (!(err instanceof TtsError)) throw err;
        // Пробрасываем текст ошибки от AI-сервиса как есть — это видно
        // в DevTools → Network → Response и помогает диагностировать без
        // доступа к серверным логам (ElevenLabs key, quota, voiceId и т.д.).
        let parsed: any;
        try { parsed = err.rawBody ? JSON.parse(err.rawBody) : null; } catch { parsed = null; }
        // eslint-disable-next-line no-console
        console.error("[tts] ai-service error", {
          chatId, msgId, voiceId,
          upstreamStatus: err.status,
          upstreamBody: err.rawBody?.slice(0, 500),
        });
        res.status(err.status).json(
          parsed ?? { error: "TTS failed", upstreamStatus: err.status, upstreamBody: err.rawBody?.slice(0, 500) },
        );
        return;
      }
      if (reservation) await this.wallet.capture(reservation.operationKey);

      // If AI service returned JSON with URL+key (S3 upload) — download the
      // audio via the S3 SDK using the INTERNAL endpoint (same pattern as
      // /media/stream for images), and proxy it as binary to the client.
      //
      // Why we don't `fetch(data.url)` anymore:
      // `data.url` is built from S3_PUBLIC_URL (the browser-facing CDN/MinIO
      // address). In production setups the API container often cannot reach
      // that public address (NAT, firewall, split-DNS), even though it can
      // reach S3 fine via the internal S3_ENDPOINT used by the SDK. That mismatch
      // was producing 502 Bad Gateway on TTS while images worked (images go
      // through /media/stream which already uses the SDK).
      if (result.kind === "s3") {
        const data = result;
        // Единицы тарификации озвучки (символы) и модель — для учёта расходов.
        const ttsChars = result.characters;
        const ttsModel = result.model;
        try {
          const { body, contentType: s3ContentType } = await this.s3Service.getObject(data.key);
          await this.chatsService.logUsage(req.user.id, "tts");
          await this.chatsService.recordVoiceJob(req.user.id, "tts", ttsModel, ttsChars, { chatId, msgId });
          res.setHeader("Content-Type", s3ContentType || "audio/mpeg");
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          body.pipe(res);
        } catch (s3Err: any) {
          // eslint-disable-next-line no-console
          console.error("[tts] s3 getObject failed", {
            key: data.key,
            url: data.url,
            err: s3Err?.message,
            code: s3Err?.Code || s3Err?.name,
          });
          // Fallback: пробуем по публичному URL — на случай если S3Service
          // не настроен в API-контейнере, но у AI он есть.
          try {
            const audioRes = await fetch(data.url);
            if (!audioRes.ok) {
              res.status(502).json({
                error: "Failed to fetch audio from storage",
                storageStatus: audioRes.status,
                key: data.key,
                url: data.url,
              });
              return;
            }
            const audioBuffer = Buffer.from(await audioRes.arrayBuffer());
            await this.chatsService.logUsage(req.user.id, "tts");
            await this.chatsService.recordVoiceJob(req.user.id, "tts", ttsModel, ttsChars, { chatId, msgId });
            res.setHeader("Content-Type", "audio/mpeg");
            res.setHeader("Content-Length", audioBuffer.length);
            res.status(200).send(audioBuffer);
          } catch (fetchErr: any) {
            res.status(502).json({
              error: "Failed to reach audio storage",
              s3Error: s3Err?.message,
              fetchError: fetchErr?.message,
              key: data.key,
              url: data.url,
            });
          }
        }
        return;
      }

      // Binary fallback (S3 not configured)
      await this.chatsService.logUsage(req.user.id, "tts");
      await this.chatsService.recordVoiceJob(req.user.id, "tts", result.model, result.characters, { chatId, msgId });
      res.setHeader("Content-Type", "audio/mpeg");
      res.setHeader("Content-Length", result.buffer.length);
      res.send(result.buffer);
    } catch (err: any) {
      // Re-throw NestJS HTTP exceptions (404, 403, etc.) so they are handled
      // by the global exception filter with the correct status code.
      if (err instanceof HttpException) throw err;
      // eslint-disable-next-line no-console
      console.error("[tts] unexpected error", { chatId, msgId, err: err?.message });
      if (!res.headersSent) {
        res.status(500).json({ error: "TTS processing failed", details: err.message });
      }
    }
  }

  // ─── Copy message (audit log) ────────────────────────────────

  /**
   * Записывает событие копирования сообщения в аудит-лог.
   * Records a copy action for a message in the audit log.
   *
   * Используется для отслеживания распространения контента, генерируемого AI.
   * Перед записью проверяется, что сообщение принадлежит чату пользователя (защита от IDOR).
   * Возвращает HTTP 200 с { ok: true } при успехе.
   *
   * @param req     — req.user.id — ID пользователя, выполнившего копирование
   * @param chatId  — UUID чата (для проверки владельца)
   * @param msgId   — UUID скопированного сообщения
   * @returns       { ok: true }
   * @throws 404    если чат или сообщение не найдено
   * @throws 403    если чат принадлежит другому пользователю
   */
  @ApiOperation({ summary: "Record copy action for a message (audit)" })
  @Post(":id/messages/:msgId/copy")
  @HttpCode(HttpStatus.OK)
  async copyMessage(
    @Req() req: any,
    @Param("id") chatId: string,
    @Param("msgId") msgId: string,
  ) {
    // Verify message belongs to user's chat
    await this.chatsService.getMessage(msgId, chatId, req.user.id);
    await this.chatsService.recordCopy(msgId, req.user.id);
    return { ok: true };
  }

  /**
   * Мягко удаляет отдельное сообщение в чате.
   * Soft-deletes a single message within a chat.
   *
   * Сообщение не удаляется физически — устанавливается deletedAt = now().
   * После удаления сообщение перестаёт возвращаться в getMessages и getMessageHistory,
   * а следовательно не попадает в контекст LLM при следующем запросе.
   * Возвращает HTTP 204 No Content при успехе.
   *
   * @param req     — req.user.id — ID текущего пользователя
   * @param chatId  — UUID чата
   * @param msgId   — UUID сообщения для удаления
   * @returns       void (HTTP 204)
   * @throws 404    если чат или сообщение не найдено
   * @throws 403    если чат принадлежит другому пользователю
   */
  @ApiOperation({ summary: "Soft delete a message" })
  @Delete(":id/messages/:msgId")
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteMessage(
    @Req() req: any,
    @Param("id") chatId: string,
    @Param("msgId") msgId: string,
  ) {
    await this.chatsService.deleteMessage(msgId, chatId, req.user.id);
  }

  // ─── Edit message: update content + soft-delete subsequent messages + stream new AI response ───

  /**
   * Редактирует сообщение пользователя и стримит перегенерированный AI-ответ (SSE).
   * Edits a user message, cascade-deletes all subsequent messages,
   * then streams a fresh AI response based on the updated history.
   *
   * Позволяет "переписать историю": изменить вопрос пользователя и получить новый ответ.
   * Это потребляет лимит сообщений дневной квоты (аналогично отправке нового сообщения).
   *
   * Последовательность выполнения:
   *  1. Проверяется дневной лимит сообщений (DemoService → HTTP 429 для free)
   *  2. Обновляется текст сообщения msgId
   *  3. Все сообщения ПОСЛЕ msgId в этом чате мягко удаляются (cascade soft-delete)
   *     (это включает предыдущий ответ ассистента и любые последующие сообщения)
   *  4. Создаётся запись AiJob (тип "chat")
   *  5. Запрашивается обновлённая история сообщений для контекста LLM
   *  6. AI-сервис генерирует новый ответ на основе изменённой истории
   *  7. SSE-поток проксируется клиенту; ответ сохраняется после завершения стрима
   *
   * @param req     — req.user.id / req.user.subscription — данные JWT-пользователя
   * @param res     — объект ответа Express (используется напрямую для SSE)
   * @param chatId  — UUID чата
   * @param msgId   — UUID сообщения для редактирования (должно принадлежать пользователю)
   * @param dto     — тело запроса: { content: string } — новый текст сообщения
   * @returns       SSE-поток с новым ответом ассистента
   * @throws 429    если превышен дневной лимит сообщений (free tier)
   * @throws 404    если чат или сообщение не найдено
   * @throws 403    если чат принадлежит другому пользователю
   * @throws 502    если AI-сервис недоступен или вернул ошибку
   */
  @ApiOperation({ summary: "Edit a message and stream regenerated AI response (SSE)" })
  @Patch(":id/messages/:msgId")
  async editMessage(
    @Req() req: any,
    @Res() res: Response,
    @Param("id") chatId: string,
    @Param("msgId") msgId: string,
    @Body() dto: EditMessageDto,
  ) {
    const abort = abortOnClientClose(res);
    await pipeSse(
      res,
      this.engine.edit({
        chatId,
        actor: toActor(req.user),
        messageId: msgId,
        content: dto.content,
        source: "web",
        signal: abort.signal,
      }),
    );
  }

  /**
   * Перегенерирует AI-ответ для указанного сообщения (SSE).
   * Regenerates the AI response starting from a specific message via Server-Sent Events.
   *
   * Мягко удаляет целевое сообщение и все последующие, затем запрашивает новый AI-ответ
   * на основе оставшейся истории чата. Считается как новое сообщение для дневного лимита.
   *
   * Отличие от editMessage:
   *  - editMessage: изменяет текст существующего сообщения пользователя → перегенерация
   *  - regenerateMessage: удаляет сообщение msgId (и всё после него) → перегенерация
   *    без изменения предшествующих сообщений (например для повторной генерации ответа ассистента)
   *
   * Последовательность выполнения:
   *  1. Проверяется дневной лимит (DemoService → HTTP 429 для free)
   *  2. Получается список сообщений ПОСЛЕ msgId в чате
   *  3. Мягко удаляются сообщения: [msgId] + все последующие
   *  4. Запрашивается оставшаяся история для контекста LLM
   *  5. Создаётся AiJob, запрашивается новый AI-ответ, SSE-поток проксируется клиенту
   *  6. Сохраняется новый ответ ассистента, обновляются AiJob и UsageLog
   *
   * SSE-формат ответа идентичен /messages (POST):
   *   data: {"content": "..."}\n\n
   *   data: {"usage": {"totalTokens": N}}\n\n
   *   data: [DONE]\n\n
   *
   * @param req     — req.user.id / req.user.subscription — данные JWT-пользователя
   * @param res     — объект ответа Express (используется напрямую для SSE)
   * @param chatId  — UUID чата
   * @param msgId   — UUID сообщения, начиная с которого выполняется перегенерация
   *                  (само сообщение и все последующие будут мягко удалены)
   * @returns       SSE-поток с новым ответом ассистента
   * @throws 429    если превышен дневной лимит сообщений (free tier)
   * @throws 404    если чат не найден
   * @throws 403    если чат принадлежит другому пользователю
   * @throws 502    если AI-сервис недоступен или вернул ошибку
   */
  @ApiOperation({ summary: "Regenerate AI response for a message (SSE)" })
  @Post(":id/messages/:msgId/regenerate")
  async regenerateMessage(
    @Req() req: any,
    @Res() res: Response,
    @Param("id") chatId: string,
    @Param("msgId") msgId: string,
  ) {
    const abort = abortOnClientClose(res);
    await pipeSse(
      res,
      this.engine.regenerate({ chatId, actor: toActor(req.user), messageId: msgId, source: "web", signal: abort.signal }),
    );
  }

  /**
   * Фото (поза) или видео (действие) персонажа в чате (пикер): спецификация собирается на сервере,
   * медиасообщение сервер добавит в диалог сам по завершении генерации.
   *
   * @returns { jobId, kind } — для отображения прогресса
   * @throws 402 INSUFFICIENT_CREDITS / 403 FREE_LIMIT_REACHED
   */
  @ApiOperation({ summary: "Generate a character photo in the chat (server-side prompt)" })
  @Post(":id/photo")
  async requestPhoto(@Req() req: any, @Param("id") chatId: string, @Body() dto: ChatPhotoDto) {
    const chat = await this.chatsService.getChat(chatId, req.user.id);
    const spec = parseGenerationSpec({
      ...(dto.spec ?? {}),
      kind: dto.kind === "video" ? "video" : "image",
      preset: "chat",
      characterId: chat.characterId,
      contentMode: req.user.isAdult === false ? "sfw" : dto.contentMode ?? req.user.contentMode,
      ...(dto.pose ? { pose: { ...((dto.spec?.pose as object) ?? {}), poses: [dto.pose] } } : {}),
    });
    return this.chatMedia.start(chat.id, toActor(req.user), spec, {
      caption: dto.pose || (dto.kind === "video" ? "video" : "photo"),
      source: "web",
    });
  }

  /**
   * Перегенерация фото/видео из ленты чата — та же спецификация, новый кадр.
   * Новое медиасообщение сервер добавит в диалог по завершении генерации.
   */
  @ApiOperation({ summary: "Regenerate a chat photo/video from the same spec" })
  @Post(":id/messages/:msgId/media-regenerate")
  async regenerateMedia(
    @Req() req: any,
    @Param("id") chatId: string,
    @Param("msgId") msgId: string,
    @Body() dto: RegenerateMediaDto,
  ) {
    const chat = await this.chatsService.getChat(chatId, req.user.id);
    const requested = dto.contentMode ?? req.user.contentMode;
    const contentMode = req.user.isAdult === false || requested === "sfw" ? "sfw" : "nsfw";
    return this.chatMedia.regenerate(chat.id, toActor(req.user), msgId, chat.characterId, contentMode);
  }

  /** Подтверждение цены медиа, предложенного в ответ на просьбу пользователя. */
  @ApiOperation({ summary: "Confirm the price of a proposed chat photo/video" })
  @Post(":id/media/confirm")
  async confirmMedia(@Req() req: any, @Param("id") chatId: string, @Body() dto: ConfirmMediaDto) {
    const chat = await this.chatsService.getChat(chatId, req.user.id);
    return this.chatMedia.confirm(chat.id, toActor(req.user), dto.token);
  }

  @ApiOperation({ summary: "Save a generated image as a chat message" })
  @Post(":id/image-message")
  async saveImageMessage(
    @Req() req: { user: { id: string } },
    @Param("id") chatId: string,
    @Body() body: { content: string; mediaUrl: string; metadata?: Record<string, unknown> },
  ) {
    await this.chatsService.getChat(chatId, req.user.id);

    const msg = await this.chatsService.saveMessage(chatId, "assistant", body.content, {
      type: "image",
      mediaUrl: body.mediaUrl,
      metadata: body.metadata,
    });

    return msg;
  }
}
