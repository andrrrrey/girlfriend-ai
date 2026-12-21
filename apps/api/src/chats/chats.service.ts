/**
 * @file chats.service.ts
 * @description Сервис управления чатами, сообщениями и AI-заданиями.
 *
 * Функциональность:
 * 1. ChatSession CRUD — создание, получение, обновление, мягкое удаление чатов
 * 2. Message CRUD — пагинация курсором, сохранение, мягкое удаление
 * 3. История для AI — getMessageHistory (последние N сообщений для контекста LLM)
 *    Сброс чата (resetChat) и галерея фото персонажа (getGallery)
 * 4. Редактирование сообщений — updateMessageContent с cascade soft-delete последующих
 * 5. AiJob трекинг — создание и завершение записей об AI-операциях
 * 6. UsageLog — аудит использования AI (токены, действия)
 * 7. MessageCopyAudit — запись событий копирования сообщений
 *
 * Паттерны безопасности:
 * - Все операции проверяют владельца через getChat() (ForbiddenException если != userId)
 * - Мягкое удаление: deletedAt = new Date() вместо физического DELETE
 * - Пагинация курсором (не offset) — стабильна при добавлении новых записей
 */

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { resolveOpenRouterChatModel } from "@repo/types";
import { PrismaService } from "../prisma.service";
import { OUTBOX_EVENTS, OutboxService } from "../outbox/outbox.service";

/** Дополнительные поля сообщения при сохранении. */
export interface SaveMessageOptions {
  /** "text" | "audio" | "image" (по умолчанию "text") */
  type?: string;
  /** Ссылка на S3-файл (аудио, изображение) */
  mediaUrl?: string;
  /** JSON с дополнительными данными */
  metadata?: Record<string, unknown>;
  /** Канал: "web" | "telegram" | "system" | "proactive" (по умолчанию "web") */
  source?: string;
  /** Внешний ID в канале (update_id Telegram и т.п.) */
  externalId?: string;
  /** Идемпотентный ключ клиента */
  clientMessageId?: string;
  /** Для ответа ассистента — ID сообщения пользователя, на которое он отвечает */
  replyToId?: string;
  /** "completed" (по умолчанию) | "failed" | "pending" */
  status?: string;
}

/**
 * Сервис для всех операций с чатами и сообщениями.
 */
@Injectable()
export class ChatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
  ) {}

  // ─── Chat Sessions ──────────────────────────────────────────────────────────

  /**
   * Создаёт новую сессию чата.
   *
   * @param userId — ID владельца чата
   * @param characterId — ID персонажа (должен существовать и не быть удалён)
   * @param title — опциональный заголовок (по умолчанию "Chat with {name}")
   * @returns ChatSession с включённым character { id, name, avatarUrl }
   * @throws NotFoundException — если персонаж не найден или удалён
   */
  async createChat(userId: string, characterId: string, title?: string) {
    // Проверяем что персонаж существует и не удалён (deletedAt: null)
    const character = await this.prisma.character.findFirst({
      where: { id: characterId, deletedAt: null, hiddenAt: null },
    });
    if (!character) throw new NotFoundException("Character not found");

    return this.prisma.chatSession.create({
      data: {
        userId,
        characterId,
        title: title || `Chat with ${character.name}`, // Дефолтный заголовок
        // Новый чат сразу наверху списка (sort по lastMessageAt DESC).
        lastMessageAt: new Date(),
      },
      include: {
        character: {
          select: { id: true, name: true, avatarUrl: true },
        },
      },
    });
  }

  /**
   * Возвращает список чатов пользователя с пагинацией курсором.
   *
   * Сортировка: по lastMessageAt DESC (активные чаты наверху), NULL — последними.
   * Для каждого чата включается последнее сообщение (для preview в списке).
   *
   * @param userId — фильтр по владельцу
   * @param cursor — ID последнего чата из предыдущей страницы (для пагинации)
   * @param limit — размер страницы (по умолчанию 20)
   * @returns { items: ChatSession[], nextCursor: string | null }
   */
  async getUserChats(userId: string, cursor?: string, limit = 20) {
    // Запрашиваем limit+1 чтобы определить есть ли следующая страница
    const chats = await this.prisma.chatSession.findMany({
      // Только активные (не мягко удалённые); диалоги клиентов бота владельца (RESELLER) скрыты.
      where: { userId, deletedAt: null, hiddenFromOwner: false, character: { hiddenAt: null } },
      orderBy: { lastMessageAt: { sort: "desc", nulls: "last" } },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), // Cursor-based pagination
      include: {
        character: {
          select: { id: true, name: true, avatarUrl: true },
        },
        messages: {
          where: { deletedAt: null },
          orderBy: { seq: "desc" },
          take: 1, // Только последнее сообщение для preview
          select: { content: true, role: true, createdAt: true },
        },
      },
    });

    const hasMore = chats.length > limit;
    const items = hasMore ? chats.slice(0, limit) : chats;

    // Кол-во сообщений ассистента по каждому чату — для бейджа непрочитанных.
    // Клиент хранит «прочитанное» значение и показывает разницу как непрочитанные.
    const ids = items.map((c) => c.id);
    const counts = ids.length
      ? await this.prisma.message.groupBy({
          by: ["chatSessionId"],
          where: { chatSessionId: { in: ids }, role: "assistant", deletedAt: null },
          _count: { _all: true },
        })
      : [];
    const countMap = new Map(counts.map((r) => [r.chatSessionId, r._count._all]));

    return {
      items: items.map((c) => ({
        id: c.id,
        title: c.title,
        character: c.character,
        chatProfileId: c.chatProfileId, // выбранный чат-профиль (персона)
        lastMessage: c.messages[0] || null, // null если сообщений нет
        lastMessageAt: c.lastMessageAt,
        createdAt: c.createdAt,
        assistantCount: countMap.get(c.id) ?? 0, // всего сообщений ассистента
        unreadCount: c.unreadCount, // непрочитанные сообщения персонажа
        proactiveEnabled: c.proactiveEnabled, // персонаж может писать первым
      })),
      nextCursor: hasMore ? items[items.length - 1]?.id : null, // null = последняя страница
    };
  }

  /**
   * Возвращает полную информацию о чате.
   * Проверяет что чат принадлежит userId.
   *
   * @param chatId — ID чата
   * @param userId — ID текущего пользователя (для проверки доступа)
   * @returns ChatSession с включённым character (включая systemPrompt и voiceId)
   * @throws NotFoundException — чат не найден или удалён
   * @throws ForbiddenException — чат принадлежит другому пользователю
   * @param opts.includeHidden — открыть и скрытый диалог клиента бота (RESELLER):
   *   только для ядра в канале Telegram; на сайте такие чаты — 404
   */
  async getChat(chatId: string, userId: string, opts: { includeHidden?: boolean } = {}) {
    const chat = await this.prisma.chatSession.findFirst({
      // Чат со скрытым модератором персонажем недоступен, пока персонажа не вернут.
      where: { id: chatId, deletedAt: null, character: { hiddenAt: null } },
      include: {
        character: {
          // systemPrompt нужен для AI-запросов; voiceId — для TTS
          select: { id: true, name: true, avatarUrl: true, systemPrompt: true, voiceId: true },
        },
        // Выбранный чат-профиль (персона) — описание прокидывается в AI-промпт
        chatProfile: {
          select: { id: true, name: true, description: true, deletedAt: true },
        },
      },
    });
    if (!chat || (chat.hiddenFromOwner && !opts.includeHidden)) throw new NotFoundException("Chat not found");
    // Защита от IDOR — проверяем что запрашивает именно владелец
    if (chat.userId !== userId) throw new ForbiddenException();
    return chat;
  }

  /** Голос есть в каталоге и включён (выбор голоса в настройках чата). */
  async isActiveVoice(voiceId: string): Promise<boolean> {
    const v = await this.prisma.voice.findFirst({ where: { voiceId, isActive: true }, select: { id: true } });
    return !!v;
  }

  /** Отмечает диалог прочитанным (бейдж непрочитанных в списке чатов). */
  async markRead(chatId: string, userId: string): Promise<void> {
    await this.getChat(chatId, userId);
    await this.prisma.chatSession.update({ where: { id: chatId }, data: { unreadCount: 0 } });
  }

  /**
   * Вкл/выкл инициативные сообщения персонажа в диалоге. Выключение снимает
   * расписание; включение — ProactiveService поставит его после следующей реплики.
   */
  async setProactive(chatId: string, userId: string, enabled: boolean, opts: { includeHidden?: boolean } = {}) {
    await this.getChat(chatId, userId, opts);
    await this.prisma.chatSession.update({
      where: { id: chatId },
      data: enabled ? { proactiveEnabled: true } : { proactiveEnabled: false, nextProactiveAt: null },
    });
  }

  /**
   * Обновляет заголовок чата.
   *
   * @param chatId — ID чата
   * @param userId — ID владельца (проверка через getChat)
   * @param data   — поля для обновления: title и/или chatProfileId (null — сброс)
   */
  async updateChat(
    chatId: string,
    userId: string,
    data: { title?: string; chatProfileId?: string | null },
  ) {
    const chat = await this.getChat(chatId, userId);

    // Если привязываем профиль — проверяем, что он принадлежит пользователю и не удалён
    if (data.chatProfileId) {
      const profile = await this.prisma.chatProfile.findFirst({
        where: { id: data.chatProfileId, userId, deletedAt: null },
      });
      if (!profile) throw new NotFoundException("Chat profile not found");
    }

    const updateData: { title?: string; chatProfileId?: string | null } = {};
    if (data.title !== undefined) updateData.title = data.title;
    if (data.chatProfileId !== undefined) updateData.chatProfileId = data.chatProfileId;

    return this.prisma.chatSession.update({
      where: { id: chat.id },
      data: updateData,
    });
  }

  /**
   * Мягко удаляет чат (устанавливает deletedAt и isActive=false).
   * Сообщения чата остаются в БД, но не возвращаются через API.
   *
   * @param chatId — ID чата
   * @param userId — ID владельца (проверка через getChat)
   */
  async deleteChat(chatId: string, userId: string) {
    const chat = await this.getChat(chatId, userId);
    return this.prisma.chatSession.update({
      where: { id: chat.id },
      data: {
        deletedAt: new Date(), // Мягкое удаление — не физический DELETE
        isActive: false,
      },
    });
  }

  // ─── Messages ───────────────────────────────────────────────────────────────

  /**
   * Возвращает сообщения чата с пагинацией курсором.
   *
   * Особенности:
   * - Запрашивает в порядке DESC (новые первые), возвращает в хронологическом порядке (reverse)
   * - nextCursor — ID самого старого сообщения на странице (для загрузки предыдущих)
   * - Исключает мягко удалённые (deletedAt: null)
   *
   * @param chatId — ID чата
   * @param userId — ID владельца (проверка через getChat)
   * @param cursor — ID сообщения для продолжения пагинации (загрузка истории вверх)
   * @param limit — размер страницы (по умолчанию 50)
   * @returns { items: Message[], nextCursor: string | null }
   */
  async getMessages(chatId: string, userId: string, cursor?: string, limit = 50) {
    await this.getChat(chatId, userId); // Проверяем доступ к чату

    const messages = await this.prisma.message.findMany({
      where: { chatSessionId: chatId, deletedAt: null, hiddenAt: null },
      orderBy: { seq: "desc" }, // DESC для cursor-пагинации
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        role: true,
        content: true,
        type: true,
        mediaUrl: true,
        metadata: true,
        status: true,
        createdAt: true,
      },
    });

    const hasMore = messages.length > limit;
    const items = hasMore ? messages.slice(0, limit) : messages;

    return {
      items: items.reverse(), // Возвращаем в хронологическом порядке (старые → новые)
      nextCursor: hasMore ? items[0]?.id : null, // ID самого старого на странице
    };
  }

  /**
   * Сохраняет сообщение, обновляет lastMessageAt чата и ставит событие
   * message.created в outbox — всё в одной транзакции.
   *
   * @param chatSessionId — ID чата
   * @param role — "user" | "assistant" | "system"
   * @param content — текст сообщения
   * @param opts — дополнительные поля (тип, медиа, источник, идемпотентные ключи, статус)
   * @param tx — транзакционный клиент, если сохранение — часть внешней транзакции
   * @returns созданное Message
   */
  async saveMessage(
    chatSessionId: string,
    role: string,
    content: string,
    opts?: SaveMessageOptions,
    tx?: Prisma.TransactionClient,
  ) {
    const run = async (db: Prisma.TransactionClient) => {
      const message = await db.message.create({
        data: {
          chatSessionId,
          role,
          content,
          type: opts?.type || "text", // По умолчанию текстовое сообщение
          mediaUrl: opts?.mediaUrl,
          metadata: opts?.metadata as Prisma.InputJsonValue, // Приводим к типу Prisma JSON
          source: opts?.source || "web",
          externalId: opts?.externalId,
          clientMessageId: opts?.clientMessageId,
          replyToId: opts?.replyToId,
          status: opts?.status || "completed",
        },
      });

      // Дата последнего сообщения — для сортировки списка чатов. Реплика
      // пользователя: диалог прочитан, отсчёт инициативных сообщений заново
      // (расписание ставит ProactiveService по событию message.created);
      // сообщение персонажа — +1 непрочитанное.
      const now = new Date();
      await db.chatSession.update({
        where: { id: chatSessionId },
        data:
          role === "user"
            ? { lastMessageAt: now, lastUserMessageAt: now, unreadCount: 0 }
            : role === "assistant"
              ? { lastMessageAt: now, unreadCount: { increment: 1 } }
              : { lastMessageAt: now },
      });

      await this.outbox.enqueue(
        db,
        OUTBOX_EVENTS.MESSAGE_CREATED,
        { messageId: message.id, chatSessionId, role, type: message.type, source: message.source },
        `${OUTBOX_EVENTS.MESSAGE_CREATED}:${message.id}`,
      );

      return message;
    };

    return tx ? run(tx) : this.prisma.$transaction(run);
  }

  /**
   * Получает конкретное сообщение с проверкой доступа.
   *
   * @param messageId — ID сообщения
   * @param chatId — ID чата (для верификации принадлежности)
   * @param userId — ID пользователя (проверка через getChat)
   * @throws NotFoundException — сообщение не найдено или удалено
   */
  async getMessage(messageId: string, chatId: string, userId: string) {
    await this.getChat(chatId, userId);
    const message = await this.prisma.message.findFirst({
      where: { id: messageId, chatSessionId: chatId, deletedAt: null, hiddenAt: null },
    });
    if (!message) throw new NotFoundException("Message not found");
    return message;
  }

  /**
   * Возвращает последние N сообщений для передачи в контекст LLM.
   *
   * Используется при формировании запроса к OpenAI Chat Completions.
   * Выбирает только role и content — минимум данных для AI.
   * Возвращает в хронологическом порядке (старые → новые).
   *
   * @param chatSessionId — ID чата
   * @param limit — количество последних сообщений (по умолчанию 20)
   * @param opts.textOnly — без фото/видео: для контекста модели (иначе модель
   *   копирует служебные подписи медиасообщений в свои ответы)
   * @returns массив { role, content }[]
   */
  async getMessageHistory(chatSessionId: string, limit = 20, opts?: { textOnly?: boolean }) {
    const messages = await this.prisma.message.findMany({
      where: {
        chatSessionId,
        deletedAt: null,
        // Для модели: без фото/видео и без старых ответов, скопировавших их служебную
        // подпись («Generated image: …») — иначе модель продолжает её повторять.
        ...(opts?.textOnly
          ? { type: { notIn: ["image", "video"] }, NOT: { content: { startsWith: "Generated " } } }
          : {}),
      },
      orderBy: { seq: "desc" }, // Берём последние N
      take: limit,
      select: { role: true, content: true }, // Только данные для LLM
    });
    return messages.reverse(); // Хронологический порядок для OpenAI messages array
  }

  /**
   * Мягко удаляет конкретное сообщение.
   *
   * @param messageId — ID сообщения
   * @param chatId — ID чата
   * @param userId — ID пользователя (проверка доступа)
   * @throws NotFoundException — сообщение не найдено
   */
  async deleteMessage(messageId: string, chatId: string, userId: string) {
    await this.getChat(chatId, userId);
    const message = await this.prisma.message.findFirst({
      where: { id: messageId, chatSessionId: chatId, deletedAt: null },
    });
    if (!message) throw new NotFoundException("Message not found");

    return this.prisma.message.update({
      where: { id: messageId },
      // Мягкое удаление; явное удаление фото убирает его и из галереи персонажа
      data: { deletedAt: new Date(), inGallery: false },
    });
  }

  /**
   * Сбрасывает чат: мягко удаляет всю историю сообщений, сам чат остаётся.
   *
   * Фото, сгенерированные в чате, пропадают из переписки, но остаются в
   * галерее персонажа (inGallery не трогаем) — см. getGallery.
   *
   * @param chatId — ID чата
   * @param userId — ID владельца (проверка через getChat)
   */
  async resetChat(chatId: string, userId: string) {
    const chat = await this.getChat(chatId, userId);
    await this.prisma.message.updateMany({
      where: { chatSessionId: chat.id, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    // Новый диалог: память, непрочитанные и расписание инициативных — с нуля.
    await this.prisma.chatSession.update({
      where: { id: chat.id },
      data: { summary: null, summaryUpToSeq: null, unreadCount: 0, proactiveCount: 0, nextProactiveAt: null, lastUserMessageAt: null },
    });
  }

  /**
   * Галерея персонажа в чате — фото, сгенерированные в этом чате
   * (в хронологическом порядке). Включает фото, скрытые сбросом чата или
   * каскадным удалением; не включает явно удалённые пользователем.
   *
   * @param chatId — ID чата
   * @param userId — ID владельца (проверка через getChat)
   */
  async getGallery(chatId: string, userId: string) {
    const chat = await this.getChat(chatId, userId);
    return this.prisma.message.findMany({
      where: { chatSessionId: chat.id, type: "image", mediaUrl: { not: null }, inGallery: true, hiddenAt: null },
      orderBy: { createdAt: "asc" },
      select: { id: true, content: true, mediaUrl: true, createdAt: true },
    });
  }

  /**
   * Возвращает все сообщения чата после указанного (по порядковому номеру seq).
   * Используется при редактировании/перегенерации для cascade-удаления последующих.
   *
   * Сгенерированные фото (type="image") в выборку НЕ попадают: перегенерация
   * текстового ответа не должна удалять фото ни из чата, ни из галереи персонажа.
   *
   * @param chatSessionId — ID чата
   * @param messageId — ID базового сообщения
   * @returns Message[] после указанного, в хронологическом порядке
   */
  async getMessagesAfter(chatSessionId: string, messageId: string) {
    const msg = await this.prisma.message.findUnique({ where: { id: messageId } });
    if (!msg) return [];

    return this.prisma.message.findMany({
      where: {
        chatSessionId,
        seq: { gt: msg.seq }, // После редактируемого сообщения
        deletedAt: null,
        type: { not: "image" }, // Фото сохраняем — их удаляют только явно
      },
      orderBy: { seq: "asc" },
    });
  }

  /**
   * Мягко удаляет массив сообщений по ID.
   * Используется для cascade-удаления при редактировании.
   *
   * @param ids — массив ID сообщений для удаления
   */
  async softDeleteMessages(ids: string[]) {
    if (ids.length === 0) return; // Оптимизация — не делаем запрос если нечего удалять
    await this.prisma.message.updateMany({
      where: { id: { in: ids } },
      data: { deletedAt: new Date() },
    });
  }

  /**
   * Обновляет содержимое пользовательского сообщения.
   *
   * Логика редактирования (cascade delete):
   * 1. Обновляем текст выбранного сообщения
   * 2. Все сообщения ПОСЛЕ него мягко удаляются
   * 3. Фронтенд затем запрашивает новый AI-ответ (regenerate)
   *
   * Это позволяет "переписать историю" — изменить вопрос и получить новый ответ.
   *
   * @param messageId — ID сообщения для редактирования
   * @param chatId — ID чата
   * @param userId — ID пользователя (проверка доступа)
   * @param content — новый текст сообщения
   */
  async updateMessageContent(messageId: string, chatId: string, userId: string, content: string) {
    await this.getChat(chatId, userId);
    const message = await this.prisma.message.findFirst({
      where: { id: messageId, chatSessionId: chatId, deletedAt: null },
    });
    if (!message) throw new NotFoundException("Message not found");
    // Редактировать можно только свои сообщения, не ответы персонажа
    if (message.role !== "user") throw new BadRequestException("Only user messages can be edited");

    // Обновляем текст сообщения
    await this.prisma.message.update({
      where: { id: messageId },
      data: { content },
    });

    // Cascade soft-delete всех сообщений после редактируемого
    // (assistant ответы устарели — AI должен сгенерировать новые)
    const after = await this.getMessagesAfter(chatId, messageId);
    if (after.length > 0) {
      await this.softDeleteMessages(after.map((m) => m.id));
    }
  }

  // ─── AiJob tracking ─────────────────────────────────────────────────────────

  /**
   * Создаёт запись AiJob для отслеживания AI-операции.
   *
   * AiJob позволяет отслеживать статус, стоимость и результат AI-запросов.
   * Обновляется worker-ом через internal API.
   *
   * @param userId — кто инициировал запрос
   * @param type — тип операции: "chat" | "stt" | "tts"
   * @param input — входные данные (опционально, для аудита)
   * @returns созданный AiJob с полем id для последующего обновления
   */
  async createAiJob(userId: string, type: string, input?: Record<string, unknown>) {
    return this.prisma.aiJob.create({
      data: {
        userId,
        type,
        status: "pending", // Начальный статус — ожидание обработки
        input: input as any,
      },
    });
  }

  /**
   * Помечает AiJob как завершённый и записывает использование токенов.
   *
   * Дополнительно проставляет в input.model модель чата из настроек
   * (MODELSLAB_CHAT_MODEL) — по ней раздел «Расходы» считает стоимость чата
   * (токены × цена за 1M токенов). Вызывается только для chat-джоб.
   *
   * @param jobId — ID задания
   * @param tokensUsed — количество токенов (опционально, только для chat)
   * @param tx — транзакционный клиент (запись вместе с ответом ассистента)
   * @param extraInput — доп. поля в input (например providerCostUsd — стоимость у провайдера)
   */
  async completeAiJob(
    jobId: string,
    tokensUsed?: number,
    tx?: Prisma.TransactionClient,
    extraInput?: Record<string, unknown>,
  ) {
    // Модель, которой отвечал чат (для учёта расходов). Зависит от выбранного
    // провайдера: OpenRouter (OPENROUTER_CHAT_MODEL) или ModelsLab
    // (MODELSLAB_CHAT_MODEL). Настройки могут отсутствовать — берём дефолты,
    // как в AI-сервисе. Если ответила запасная модель, AI-сервис сообщает её,
    // и она приходит в extraInput.model (перекрывает значение из настроек).
    const [providerSetting, mlSetting, orSetting, job] = await Promise.all([
      this.prisma.appSetting.findUnique({ where: { key: "CHAT_PROVIDER" } }),
      this.prisma.appSetting.findUnique({ where: { key: "MODELSLAB_CHAT_MODEL" } }),
      this.prisma.appSetting.findUnique({ where: { key: "OPENROUTER_CHAT_MODEL" } }),
      this.prisma.aiJob.findUnique({ where: { id: jobId }, select: { input: true } }),
    ]);
    const provider = (providerSetting?.value || "modelslab").toLowerCase();
    const model =
      provider === "openrouter"
        ? resolveOpenRouterChatModel(orSetting?.value)
        : mlSetting?.value || "llama-3.1-8b-uncensored";
    const input = { ...((job?.input as Record<string, unknown>) ?? {}), model, provider, ...(extraInput ?? {}) };

    await (tx ?? this.prisma).aiJob.update({
      where: { id: jobId },
      data: {
        status: "completed",
        tokensUsed,
        completedAt: new Date(),
        input: input as any,
      },
    });
  }

  /**
   * Записывает событие использования AI в UsageLog.
   *
   * Используется для аудита и аналитики потребления ресурсов.
   *
   * @param userId — кто использовал
   * @param action — тип действия: "chat_message" | "stt" | "tts" | "generation"
   * @param tokensUsed — токены (только для chat)
   * @param tx — транзакционный клиент (запись вместе с ответом ассистента)
   */
  async logUsage(userId: string, action: string, tokensUsed?: number, tx?: Prisma.TransactionClient) {
    await (tx ?? this.prisma).usageLog.create({
      data: { userId, action, tokensUsed },
    });
  }

  /**
   * Помечает AiJob как проваленный (ошибка провайдера, обрыв клиентом).
   *
   * @param jobId — ID задания
   * @param error — причина (сохраняется для диагностики)
   */
  async failAiJob(jobId: string, error: string, tx?: Prisma.TransactionClient) {
    await (tx ?? this.prisma).aiJob.update({
      where: { id: jobId },
      data: { status: "failed", error: error.slice(0, 1000), completedAt: new Date() },
    });
  }

  /**
   * Записывает завершённую голосовую операцию (TTS/STT) как AiJob — по этим
   * записям раздел «Расходы» в админке считает стоимость озвучки и распознавания
   * (аналогично тому, как image/video считаются по AiJob).
   *
   * В `input` кладём:
   *  - model — модель провайдера (ElevenLabs/Whisper), это ключ для тарифа;
   *  - units — единицы тарификации: для "tts" число символов текста,
   *            для "stt" длительность аудио в секундах (может быть null,
   *            если провайдер не вернул длительность — тогда стоимость = 0).
   *
   * @param userId — кто инициировал операцию
   * @param type   — "tts" | "stt"
   * @param model  — идентификатор модели провайдера
   * @param units  — символы (tts) или секунды аудио (stt); null если неизвестно
   * @param meta   — доп. поля для аудита (chatId/msgId и т.п.)
   */
  async recordVoiceJob(
    userId: string,
    type: "tts" | "stt",
    model: string,
    units: number | null,
    meta?: Record<string, unknown>,
  ) {
    await this.prisma.aiJob.create({
      data: {
        userId,
        type,
        status: "completed",
        completedAt: new Date(),
        input: {
          model,
          ...(units != null ? { units } : {}),
          ...(meta ?? {}),
        } as any,
      },
    });
  }

  // ─── Message Copy Audit ──────────────────────────────────────────────────────

  /**
   * Записывает событие копирования сообщения в аудит-лог.
   *
   * Используется для отслеживания распространения контента.
   * Вызывается из chats.controller при POST /messages/:id/copy.
   *
   * @param messageId — ID скопированного сообщения
   * @param userId — кто скопировал
   */
  async recordCopy(messageId: string, userId: string) {
    return this.prisma.messageCopyAudit.create({
      data: { messageId, userId },
    });
  }
}
