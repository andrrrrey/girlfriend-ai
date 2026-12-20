/**
 * @file legal.controller.ts
 * @description Юридические эндпоинты.
 *
 * - GET/POST /legal/consents   — согласия вошедшего пользователя (JWT)
 * - POST /legal/withdrawals     — «Withdraw from contract»; доступно и без входа,
 *                                 чтобы закрытый/заблокированный аккаунт не мешал отказу
 * - POST /legal/reports         — жалоба на контент без аккаунта
 * - GET/PATCH /admin/withdrawals — обработка заявлений в админке
 */

import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request } from "express";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { OptionalJwtAuthGuard } from "../auth/guards/optional-jwt-auth.guard";
import { RolesGuard, Roles } from "../auth/guards/roles.guard";
import { TurnstileService } from "../auth/turnstile.service";
import { LegalService } from "./legal.service";
import { CreatePublicReportDto, CreateWithdrawalDto, UpdateConsentsDto, UpdateWithdrawalDto } from "./dto/legal.dto";

function clientIp(req: Request): string | undefined {
  return (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip;
}

@Controller("legal")
export class LegalController {
  constructor(
    private legal: LegalService,
    private turnstile: TurnstileService,
  ) {}

  @Get("consents")
  @UseGuards(JwtAuthGuard)
  getConsents(@Req() req: any) {
    return this.legal.getConsents(req.user.id);
  }

  @Post("consents")
  @UseGuards(JwtAuthGuard)
  updateConsents(@Req() req: any, @Body() dto: UpdateConsentsDto) {
    return this.legal.updateConsents(req.user.id, dto);
  }

  @Post("withdrawals")
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  async createWithdrawal(@Req() req: any, @Body() dto: CreateWithdrawalDto) {
    const userId: string | null = req.user?.id ?? null;
    // Вошедшему пользователю капча не нужна; гостю — защита от автоматических заявок.
    if (!userId && !(await this.turnstile.verify(dto.turnstileToken, clientIp(req)))) {
      throw new UnauthorizedException("Captcha verification failed");
    }
    return this.legal.createWithdrawal(userId, dto);
  }

  @Post("reports")
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  async createReport(@Req() req: any, @Body() dto: CreatePublicReportDto) {
    const userId: string | null = req.user?.id ?? null;
    if (!userId && !(await this.turnstile.verify(dto.turnstileToken, clientIp(req)))) {
      throw new UnauthorizedException("Captcha verification failed");
    }
    return this.legal.createPublicReport(userId, dto);
  }
}

@Controller("admin/withdrawals")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles("admin")
export class LegalAdminController {
  constructor(private legal: LegalService) {}

  @Get()
  list(@Query("status") status?: string, @Query("limit") limit?: string, @Query("offset") offset?: string) {
    return this.legal.listWithdrawals({
      status: status || undefined,
      limit: limit ? parseInt(limit, 10) : 50,
      offset: offset ? parseInt(offset, 10) : 0,
    });
  }

  @Patch(":id")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateWithdrawalDto) {
    return this.legal.updateWithdrawal(id, dto);
  }
}
