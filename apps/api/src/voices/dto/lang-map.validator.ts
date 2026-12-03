/**
 * @file lang-map.validator.ts
 * @description Валидатор объекта «язык сайта → строка» ({ en, ru, de, fr }):
 * описания и URL образцов голоса. Неизвестные языки и не-строки отклоняются.
 */

import { registerDecorator, type ValidationOptions } from "class-validator";

export const SITE_LANGS = ["en", "ru", "de", "fr"] as const;

export function isLangMap(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(
    ([k, v]) => (SITE_LANGS as readonly string[]).includes(k) && typeof v === "string" && v.length <= 1000,
  );
}

export function IsLangMap(options?: ValidationOptions) {
  return (object: object, propertyName: string) =>
    registerDecorator({
      name: "isLangMap",
      target: object.constructor,
      propertyName,
      options: { message: `${propertyName} must map ${SITE_LANGS.join("/")} to strings`, ...options },
      validator: { validate: isLangMap },
    });
}
