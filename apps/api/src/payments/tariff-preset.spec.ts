import { PRESET_PRODUCTS } from "./tariff-preset";
import { TariffPresetService } from "./tariff-preset.service";

function setup() {
  const products: any[] = [{ id: "old", code: null, active: true, isDefault: true }];
  const settings = new Map<string, string>([["ENABLED_VIDEO_MODELS", '["atlascloud/van-2.6/text-to-video"]']]);
  const prisma: any = {
    billingProduct: {
      findMany: async ({ where }: any) => products.filter((p) => where.code.in.includes(p.code)),
      updateMany: async ({ where, data }: any) => {
        const rows = products.filter((p) => (where.isDefault ? p.isDefault : p.active && !PRESET_PRODUCTS.some((x) => x.code === p.code)));
        rows.forEach((p) => Object.assign(p, data));
        return { count: rows.length };
      },
      upsert: async ({ where, create, update }: any) => {
        const found = products.find((p) => p.code === where.code);
        if (found) Object.assign(found, update);
        else products.push({ ...create });
      },
    },
    appSetting: {
      findUnique: async ({ where }: any) => (settings.has(where.key) ? { value: settings.get(where.key) } : null),
      update: async ({ where, data }: any) => settings.set(where.key, data.value),
      upsert: async ({ where, update }: any) => settings.set(where.key, update.value),
    },
  };
  prisma.$transaction = async (fn: any) => fn(prisma);
  const pricing: any = { setPrices: jest.fn(async () => ({ version: 5 })) };
  const config: any = { invalidate: jest.fn(), isEnforced: async () => false };
  return { products, settings, pricing, service: new TariffPresetService(prisma, pricing, config) };
}

describe("TariffPresetService", () => {
  it("создаёт 10 продуктов, повтор их обновляет, а не дублирует", async () => {
    const { service, products, settings, pricing } = setup();
    expect(await service.apply(true, "admin")).toMatchObject({ created: 10, updated: 0, disabled: 1 });
    products.find((p) => p.code === "pro_month").priceMinor = 1;
    expect(await service.apply(true, "admin")).toMatchObject({ created: 0, updated: 10, disabled: 0 });
    expect(products).toHaveLength(11);
    expect(products.find((p) => p.code === "pro_month").priceMinor).toBe(2499);
    expect(products.find((p) => p.code === "pro_month")).not.toHaveProperty("titleEn");
    expect(products.filter((p) => p.isDefault).map((p) => p.code)).toEqual(["pro_month", "pack_medium"]);
    expect(settings.get("WELCOME_BONUS_CREDITS")).toBe("12");
    expect(JSON.parse(settings.get("ENABLED_VIDEO_MODELS")!)).toHaveLength(2);
    expect(pricing.setPrices.mock.calls[0][0]).toMatchObject({ chat_message: 0, image: 4, video: 30 });
  });

  it("без галочки прежние продукты остаются в продаже", async () => {
    const { service, products } = setup();
    await service.apply(false, "admin");
    expect(products[0].active).toBe(true);
  });

  it("годовой тариф — 12 порций по цене 9 месяцев", () => {
    for (const plan of ["basic", "pro", "ultra"]) {
      const month = PRESET_PRODUCTS.find((p) => p.code === `${plan}_month`)!;
      const year = PRESET_PRODUCTS.find((p) => p.code === `${plan}_year`)!;
      expect(year).toMatchObject({ credits: month.credits, creditGrants: 12, periodDays: 365, priceMinor: month.priceMinor * 9 });
    }
  });
});
