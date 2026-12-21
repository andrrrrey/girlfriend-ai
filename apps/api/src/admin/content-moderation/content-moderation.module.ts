import { Module } from "@nestjs/common";
import { GenerationModule } from "../../generation/generation.module";
import { PrismaService } from "../../prisma.service";
import { S3Module } from "../../s3/s3.module";
import { ContentModerationController } from "./content-moderation.controller";
import { ContentModerationService } from "./content-moderation.service";

@Module({
  imports: [GenerationModule, S3Module],
  controllers: [ContentModerationController],
  providers: [ContentModerationService, PrismaService],
})
export class ContentModerationModule {}
