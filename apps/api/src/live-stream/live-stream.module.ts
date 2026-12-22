/**
 * Прямой эфир (/live): статус потока из relay-kit, публичное чтение чата и
 * WebSocket, в который пишут только вошедшие пользователи. См. docs/live-stream.md.
 */

import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { CryptoService } from "../common/crypto.service";
import { ModerationService } from "../moderation/moderation.service";
import { PrismaService } from "../prisma.service";
import { LiveChatGateway } from "./live-chat.gateway";
import { LiveChatLimiter } from "./live-chat-limiter.service";
import { LiveChatService } from "./live-chat.service";
import { LiveHubService } from "./live-hub.service";
import { LiveSettingsController } from "./live-settings.controller";
import { LiveSettingsService } from "./live-settings.service";
import { buildLiveConfig, LIVE_CONFIG } from "./live-stream.config";
import { LiveStreamController } from "./live-stream.controller";
import { RelayClient } from "./relay.client";
import { StreamStatusService } from "./stream-status.service";

@Module({
  imports: [AuthModule], // JwtService для проверки токена в WebSocket
  controllers: [LiveStreamController, LiveSettingsController],
  providers: [
    { provide: LIVE_CONFIG, useFactory: () => buildLiveConfig() },
    PrismaService,
    CryptoService,
    ModerationService,
    RelayClient,
    LiveSettingsService,
    LiveHubService,
    StreamStatusService,
    LiveChatLimiter,
    LiveChatService,
    LiveChatGateway,
  ],
})
export class LiveStreamModule {}
