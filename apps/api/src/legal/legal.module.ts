import { Module } from "@nestjs/common";
import { PrismaService } from "../prisma.service";
import { EmailService } from "../auth/email.service";
import { TurnstileService } from "../auth/turnstile.service";
import { LegalAdminController, LegalController } from "./legal.controller";
import { LegalService } from "./legal.service";

/** Согласия, отказ от договора, жалобы без аккаунта (юридический пакет 17.12.2026). */
@Module({
  controllers: [LegalController, LegalAdminController],
  providers: [LegalService, PrismaService, EmailService, TurnstileService],
  exports: [LegalService],
})
export class LegalModule {}
