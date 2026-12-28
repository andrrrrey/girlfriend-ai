/**
 * @file payments.module.ts
 * @description Платежи сайта. Адаптеры провайдеров подключаются в PAYMENT_PROVIDERS.
 */

import { Module } from "@nestjs/common";
import { EmailService } from "../auth/email.service";
import { PrismaService } from "../prisma.service";
import { FulfillmentService } from "./fulfillment.service";
import { PaymentEventsService } from "./payment-events.service";
import { PAYMENT_PROVIDERS, type PaymentProvider } from "./payment-provider";
import { PaymentReconciliationService } from "./payment-reconciliation.service";
import { PaymentRegistryService } from "./payment-registry.service";
import { PaymentsAdminController } from "./payments-admin.controller";
import { PaymentsAdminService } from "./payments-admin.service";
import { PaymentsController } from "./payments.controller";
import { PaymentsService } from "./payments.service";
import { CreditGrantsService } from "./credit-grants";
import { TariffPresetService } from "./tariff-preset.service";
import { ProviderConfigService } from "./provider-config.service";
import { CoinGateProvider } from "./providers/coingate.provider";
import { NowPaymentsProvider } from "./providers/nowpayments.provider";
import { UpGateProvider } from "./providers/upgate.provider";

@Module({
  controllers: [PaymentsController, PaymentsAdminController],
  providers: [
    PrismaService,
    EmailService, // подтверждение покупки по email (FulfillmentService)
    CoinGateProvider,
    UpGateProvider,
    NowPaymentsProvider,
    {
      provide: PAYMENT_PROVIDERS,
      useFactory: (coingate: CoinGateProvider, upgate: UpGateProvider, nowpayments: NowPaymentsProvider): PaymentProvider[] => [
        coingate,
        upgate,
        nowpayments,
      ],
      inject: [CoinGateProvider, UpGateProvider, NowPaymentsProvider],
    },
    ProviderConfigService,
    PaymentRegistryService,
    FulfillmentService,
    CreditGrantsService,
    PaymentEventsService,
    PaymentReconciliationService,
    PaymentsService,
    PaymentsAdminService,
    TariffPresetService,
  ],
  exports: [PaymentsService, ProviderConfigService, PaymentRegistryService],
})
export class PaymentsModule {}
