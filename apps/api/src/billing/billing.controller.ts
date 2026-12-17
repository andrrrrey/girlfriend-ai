/**
 * @file billing.controller.ts
 * @description Кошелёк текущего пользователя.
 *
 *   GET /billing/wallet  — баланс: { balance, reserved, available, enforced }
 *   GET /billing/ledger  — журнал операций (cursor-пагинация)
 *   GET /billing/prices  — действующие цены и стартовый бонус (публично: их видит
 *                          и гость на странице покупки кредитов)
 */

import { Controller, Get, Query, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { WalletService } from "./wallet.service";
import { PricingService } from "./pricing.service";
import { BillingConfigService } from "./billing-config.service";

@ApiTags("billing")
@Controller("billing")
export class BillingController {
  constructor(
    private readonly wallet: WalletService,
    private readonly pricing: PricingService,
    private readonly config: BillingConfigService,
  ) {}

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: "Current user's credit balance" })
  @Get("wallet")
  async getWallet(@Req() req: any) {
    return this.wallet.getSummary(req.user.id);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: "Current user's credit ledger (newest first)" })
  @ApiQuery({ name: "cursor", required: false })
  @ApiQuery({ name: "limit", required: false })
  @Get("ledger")
  async getLedger(@Req() req: any, @Query("cursor") cursor?: string, @Query("limit") limit?: string) {
    return this.wallet.listLedger(req.user.id, cursor, limit ? parseInt(limit, 10) || undefined : undefined);
  }

  @ApiOperation({ summary: "Active credit prices and the welcome bonus (public)" })
  @Get("prices")
  async getPrices() {
    const [{ version, items }, welcomeBonus] = await Promise.all([this.pricing.getActive(), this.config.welcomeBonus()]);
    return { version, items, welcomeBonus };
  }
}
