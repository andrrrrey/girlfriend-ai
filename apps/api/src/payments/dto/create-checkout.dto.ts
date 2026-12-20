/**
 * @file create-checkout.dto.ts
 * @description Тело запроса POST /payments/checkout.
 */

import { Equals, IsBoolean, IsIn, IsOptional, IsUUID } from "class-validator";
import { PAYMENT_PROVIDER_IDS, type PaymentProviderId } from "../payment-provider";

export class CreateCheckoutDto {
  @IsUUID()
  productId!: string;

  @IsIn(PAYMENT_PROVIDER_IDS)
  provider!: PaymentProviderId;

  /** Согласие с условиями покупки; момент согласия сохраняется в платеже. */
  @Equals(true)
  acceptTerms!: boolean;

  /**
   * Явная просьба начать услугу до конца 14-дневного срока отказа (Internal Review,
   * Part V, п. 7: ongoing service). Момент сохраняется в платеже.
   */
  @Equals(true)
  requestEarlyPerformance!: boolean;

  /** Согласие на регулярные списания — обязательно для подписки с автопродлением. */
  @IsOptional()
  @IsBoolean()
  authorizeRecurring?: boolean;
}
