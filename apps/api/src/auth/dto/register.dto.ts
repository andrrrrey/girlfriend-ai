/**
 * @file register.dto.ts
 * @description DTO для запроса регистрации нового пользователя.
 *
 * Валидируется глобальным ValidationPipe (whitelist + forbidNonWhitelisted).
 * Неизвестные поля в теле запроса вызовут HTTP 400.
 */

import { Equals, IsBoolean, IsEmail, IsIn, IsOptional, IsString, MinLength } from "class-validator";

/**
 * Тело запроса POST /auth/register
 */
export class RegisterDto {
  /** Email пользователя. Должен быть валидным email-адресом. */
  @IsEmail()
  email!: string;

  /**
   * Пароль в открытом виде.
   * Минимальная длина: 6 символов.
   * Будет захеширован bcrypt (BCRYPT_ROUNDS=10) перед сохранением в БД.
   */
  @IsString()
  @MinLength(6)
  password!: string;

  @IsString()
  @IsOptional()
  turnstileToken?: string;

  /**
   * Подтверждение возраста 18+ на форме регистрации.
   * Сервис только для взрослых (Age Assurance and Child Safety Policy): false — отказ в регистрации.
   * Опционально для обратной совместимости; отсутствие трактуется как 18+.
   */
  @IsBoolean()
  @IsOptional()
  isAdult?: boolean;

  /**
   * Принятие Terms of Service и подтверждение возраста (Internal Review, Part V, п. 2).
   * Версия Terms и время принятия сохраняются в профиле.
   */
  @Equals(true)
  acceptTerms!: boolean;

  /** Необязательная рассылка новостей и предложений (галочка не отмечена заранее). */
  @IsBoolean()
  @IsOptional()
  marketingOptIn?: boolean;

  /** Язык интерфейса при регистрации — для письма и профиля. */
  @IsOptional()
  @IsIn(["en", "ru", "de", "fr"])
  lang?: string;
}
