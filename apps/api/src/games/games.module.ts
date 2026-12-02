import { Module } from "@nestjs/common";
import { PrismaService } from "../prisma.service";
import { S3Module } from "../s3/s3.module";
import { DemoModule } from "../demo/demo.module";
import { GamesController } from "./games.controller";
import { GamesAdminController } from "./games-admin.controller";
import { GamesService } from "./games.service";
import { GamesAiService } from "./ai/games-ai.service";
import { GamesUploadService } from "./import/games-upload.service";

/** Игры-свидания из пакета студии квестов: витрина, проигрыватель, медиа, прогресс, админка, загрузка пакетов. */
@Module({
  imports: [S3Module, DemoModule],
  controllers: [GamesController, GamesAdminController],
  providers: [GamesService, GamesAiService, GamesUploadService, PrismaService],
})
export class GamesModule {}
