/**
 * @file tariff-preset.ts
 * @description Готовый набор тарифов: подписки, пакеты токенов и цены действий.
 * Создаётся кнопкой в админке («Платежи» → «Каталог»). Повторный запуск не плодит
 * дубли: продукт находится по коду и возвращается к значениям набора.
 */

import type { PriceItems } from "../billing/pricing";

/** Годовой тариф: токены приходят 12 порциями, по одной раз в 30 дней. */
const YEAR = { periodDays: 365, creditGrants: 12 };
const MONTH = { periodDays: 30, creditGrants: 1 };
const PACK = { periodDays: null, creditGrants: 1 };

export interface PresetProduct {
  code: string;
  kind: "premium" | "credits";
  title: string;
  /** Название в английских письмах о покупке. */
  titleEn: string;
  priceMinor: number;
  /** Токенов в одной порции. */
  credits: number;
  creditGrants: number;
  periodDays: number | null;
  isDefault: boolean;
}

export const PRESET_PRODUCTS: PresetProduct[] = [
  { code: "basic_month", kind: "premium", title: "Обычный, месяц", titleEn: "Basic, monthly", priceMinor: 1299, credits: 300, ...MONTH, isDefault: false },
  { code: "pro_month", kind: "premium", title: "Про, месяц", titleEn: "Pro, monthly", priceMinor: 2499, credits: 1000, ...MONTH, isDefault: true },
  { code: "ultra_month", kind: "premium", title: "Ультра, месяц", titleEn: "Ultra, monthly", priceMinor: 4999, credits: 3000, ...MONTH, isDefault: false },
  { code: "basic_year", kind: "premium", title: "Обычный, год", titleEn: "Basic, annual", priceMinor: 11691, credits: 300, ...YEAR, isDefault: false },
  { code: "pro_year", kind: "premium", title: "Про, год", titleEn: "Pro, annual", priceMinor: 22491, credits: 1000, ...YEAR, isDefault: false },
  { code: "ultra_year", kind: "premium", title: "Ультра, год", titleEn: "Ultra, annual", priceMinor: 44991, credits: 3000, ...YEAR, isDefault: false },
  { code: "pack_small", kind: "credits", title: "Малый", titleEn: "Small", priceMinor: 999, credits: 500, ...PACK, isDefault: false },
  { code: "pack_medium", kind: "credits", title: "Средний", titleEn: "Medium", priceMinor: 2499, credits: 1400, ...PACK, isDefault: true },
  { code: "pack_large", kind: "credits", title: "Большой", titleEn: "Large", priceMinor: 4999, credits: 3000, ...PACK, isDefault: false },
  { code: "pack_max", kind: "credits", title: "Максимальный", titleEn: "Maximum", priceMinor: 9999, credits: 6500, ...PACK, isDefault: false },
];

/** Модели Wan 2.7 — «качественное видео» и продолжение ролика. */
export const PRESET_PRICES: PriceItems = {
  chat_message: 0,
  chat_greeting: 0,
  stt_message: 3,
  tts_per_1k_chars: 3,
  image: 4,
  image_hires_extra: 0,
  video: 30,
  image_models: {},
  video_models: {
    "alibaba/wan-2.7/text-to-video": 80,
    "alibaba/wan-2.7/image-to-video": 80,
  },
};

/** 3 бесплатные картинки новичка по 4 токена. */
export const PRESET_WELCOME_BONUS = 12;

/** Английское название продукта набора для писем. */
export function presetTitleEn(code: string | null | undefined): string | undefined {
  return PRESET_PRODUCTS.find((p) => p.code === code)?.titleEn;
}
