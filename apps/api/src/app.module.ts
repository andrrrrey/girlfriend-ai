/**
 * @file app.module.ts
 * @description Корневой модуль NestJS API-приложения.
 *
 * Объединяет все функциональные модули:
 * - QueueModule      — BullMQ очередь заданий (глобальный, доступен везде)
 * - AuthModule       — регистрация, логин, JWT, refresh-токены
 * - UsersModule      — профиль пользователя, смена пароля, социальные ссылки
 * - AdminModule      — управление персонажами, пользователями, настройками (только admin-роль)
 * - InternalModule   — внутренние эндпоинты для межсервисного взаимодействия (ai, worker)
 * - ChatsModule      — чаты, сообщения, SSE-стриминг, голос, TTS
 * - CleanupModule    — cron-задача удаления неактивных чатов (запускается в 03:00 UTC)
 *
 * PrismaService подключён на уровне корневого модуля и экспортируется для использования
 * в дочерних модулях. Каждый модуль может также подключить собственный PrismaService.
 */

import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerModule, ThrottlerGuard } from "@nestjs/throttler";
import { HealthController } from "./health.controller";
import { PrismaService } from "./prisma.service";
import { AuthModule } from "./auth/auth.module";
import { UsersModule } from "./users/users.module";
import { ChatProfilesModule } from "./chat-profiles/chat-profiles.module";
import { AdminModule } from "./admin/admin.module";
import { InternalModule } from "./internal/internal.module";
import { ChatsModule } from "./chats/chats.module";
import { CleanupModule } from "./cleanup/cleanup.module";
import { QueueModule } from "./queue/queue.module";
import { RedisModule } from "./common/redis.module";
import { OutboxModule } from "./outbox/outbox.module";
import { BillingModule } from "./billing/billing.module";
import { TelegramModule } from "./telegram/telegram.module";
import { PaymentsModule } from "./payments/payments.module";
import { AnalyticsModule } from "./analytics/analytics.module";
import { GenerationModule } from "./generation/generation.module";
import { MediaModule } from "./media/media.module";
import { LikesModule } from "./likes/likes.module";
import { CommentsModule } from "./comments/comments.module";
import { ReportsModule } from "./reports/reports.module";
import { LegalModule } from "./legal/legal.module";
import { BlogModule } from "./blog/blog.module";
import { VoicesModule } from "./voices/voices.module";
import { AutogenModule } from "./admin/autogen/autogen.module";
import { GentestModule } from "./admin/gentest/gentest.module";
import { EngagementGenModule } from "./admin/engagement-gen/engagement-gen.module";
import { AutochatModule } from "./admin/autochat/autochat.module";
import { OptionSynonymsModule } from "./admin/option-synonyms/option-synonyms.module";
import { CharacterIdentityModule } from "./admin/character-identity/character-identity.module";
import { MediaCacheAdminModule } from "./admin/media-cache/media-cache-admin.module";
import { ContentModerationModule } from "./admin/content-moderation/content-moderation.module";
import { ProactiveAdminModule } from "./admin/proactive/proactive-admin.module";
import { GamesModule } from "./games/games.module";
import { QaModule } from "./qa/qa.module";
import { LiveStreamModule } from "./live-stream/live-stream.module";

@Module({
  imports: [
    // 300 запросов в минуту с одного IP по умолчанию
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
    QueueModule,    // Глобальный модуль BullMQ-очереди (регистрирует AI_QUEUE токен)
    RedisModule,    // Глобальный: Redis-клиент, распределённые локи, планировщик, шифрование
    OutboxModule,   // Глобальный: outbox гарантированной доставки событий во внешние каналы
    BillingModule,  // Глобальный: кошелёк кредитов, цены, резервы и списания AI-операций
    AnalyticsModule, // Глобальный модуль серверной аналитики PostHog (no-op без POSTHOG_KEY)
    AuthModule,     // JWT-аутентификация и управление сессиями
    UsersModule,    // Операции с профилем текущего пользователя
    ChatProfilesModule, // Чат-профили (персоны) пользователя
    AdminModule,    // Административные операции (защищены ролью "admin")
    InternalModule, // Внутренние API для ai-сервиса и worker-а (без аутентификации!)
    ChatsModule,      // Чаты, сообщения, SSE, STT, TTS
    TelegramModule,   // Личные Telegram-боты: webhook/polling, общий диалог с сайтом
    PaymentsModule,   // Платежи сайта: каталог, checkout, webhook, начисления
    GenerationModule, // Генерация изображений (ModelsLab API)
    MediaModule,      // Presigned URL эндпоинты для медиафайлов (R2/S3)
    CleanupModule,    // Фоновая задача: мягкое удаление неактивных чатов
    LikesModule,      // Лайки (полиморфные: персонажи, комментарии, галерея, shorts)
    CommentsModule,   // Комментарии к персонажам
    ReportsModule,    // Жалобы на персонажей
    LegalModule,      // Согласия, отказ от договора, жалобы без аккаунта
    BlogModule,       // Блог: публичное чтение + админский CRUD записей
    VoicesModule,     // Каталог голосов ElevenLabs: публичный список + админский CRUD
    AutogenModule,    // Фоновая автогенерация персонажей (админка)
    GentestModule,    // Тестовый перебор генераций (админка)
    EngagementGenModule, // Фоновая автогенерация контента для персонажей (админка)
    AutochatModule,   // Автопереписка робота с персонажами + анализ (админка, QA)
    OptionSynonymsModule, // Автогенерация синонимов опций генерации (админка)
    CharacterIdentityModule, // Описание аватаров персонажей моделью со зрением (админка)
    MediaCacheAdminModule, // Общий кэш фото/видео чата: статистика и модерация (админка)
    ContentModerationModule, // Скрытие, возврат и удаление персонажей/фото/видео (модератор и админ)
    ProactiveAdminModule, // Инициативные сообщения: политика и A/B-статистика (админка)
    QaModule,         // Чек-лист тестирования по отдельной ссылке (/qa/:key)
    GamesModule,      // Игры-свидания из пакета студии: витрина, проигрыватель, медиа, прогресс
    LiveStreamModule, // Прямой эфир: статус relay-kit, WebSocket-чат зрителей
  ],
  controllers: [HealthController], // GET /health — для Docker healthcheck и readiness probe
  providers: [
    PrismaService,                             // Prisma-клиент для подключения к PostgreSQL
    { provide: APP_GUARD, useClass: ThrottlerGuard }, // Глобальный rate-limit guard
  ],
})
export class AppModule {}
