/**
 * @file tariff-preset.service.ts
 * @description Создаёт в базе набор тарифов из tariff-preset.ts: продукты каталога,
 * цены действий и стартовый бонус. Запускается кнопкой в админке; повтор безопасен.
 *
 * Блокировку при нехватке кредитов (BILLING_ENFORCED) не меняет: её включает админ.
 */

import { Injectable, Logger } from "@nestjs/common";
import { BILLING_SETTINGS, BillingConfigService } from "../billing/billing-config.service";
import { PricingService } from "../billing/pricing.service";
import { VIDEO_QUALITY_MODEL } from "../generation/models";
import { PrismaService } from "../prisma.service";
import { PRESET_PRICES, PRESET_PRODUCTS, PRESET_WELCOME_BONUS } from "./tariff-preset";

const ENABLED_VIDEO_MODELS = "ENABLED_VIDEO_MODELS";

@Injectable()
export class TariffPresetService {
  private readonly logger = new Logger(TariffPresetService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingService,
    private readonly config: BillingConfigService,
  ) {}

  async apply(disableOthers: boolean, actorUserId: string) {
    const codes = PRESET_PRODUCTS.map((p) => p.code);
    const result = await this.prisma.$transaction(async (db) => {
      const existing = await db.billingProduct.findMany({ where: { code: { in: codes } }, select: { code: true } });
      const known = new Set(existing.map((p) => p.code));

      // По умолчанию на витрине один продукт каждого типа.
      await db.billingProduct.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
      let disabled = 0;
      if (disableOthers) {
        const others = await db.billingProduct.updateMany({
          where: { active: true, OR: [{ code: null }, { code: { notIn: codes } }] },
          data: { active: false },
        });
        disabled = others.count;
      }
      for (const [index, { titleEn: _titleEn, code, ...product }] of PRESET_PRODUCTS.entries()) {
        const data = { ...product, currency: "USD", active: true, sortOrder: index + 1 };
        await db.billingProduct.upsert({ where: { code }, create: { code, ...data }, update: data });
      }
      await db.appSetting.upsert({
        where: { key: BILLING_SETTINGS.WELCOME_BONUS },
        create: { key: BILLING_SETTINGS.WELCOME_BONUS, value: String(PRESET_WELCOME_BONUS) },
        update: { value: String(PRESET_WELCOME_BONUS) },
      });
      await this.enableQualityVideo(db);
      return { created: codes.filter((code) => !known.has(code)).length, updated: known.size, disabled };
    });

    this.config.invalidate();
    const prices = await this.pricing.setPrices(PRESET_PRICES, actorUserId);
    this.logger.log(`tariff preset applied by ${actorUserId}: ${JSON.stringify(result)} prices v${prices.version}`);
    return { ...result, priceVersion: prices.version, enforced: await this.config.isEnforced() };
  }

  /** Если список видеомоделей уже ограничен в настройках, добавляет туда качественную. */
  private async enableQualityVideo(db: Pick<PrismaService, "appSetting">) {
    const row = await db.appSetting.findUnique({ where: { key: ENABLED_VIDEO_MODELS } });
    if (!row) return;
    let ids: unknown;
    try {
      ids = JSON.parse(row.value);
    } catch {
      return;
    }
    if (!Array.isArray(ids) || ids.includes(VIDEO_QUALITY_MODEL.scratch)) return;
    await db.appSetting.update({
      where: { key: ENABLED_VIDEO_MODELS },
      data: { value: JSON.stringify([...ids, VIDEO_QUALITY_MODEL.scratch]) },
    });
  }
}
