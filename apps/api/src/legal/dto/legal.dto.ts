/**
 * @file legal.dto.ts
 * @description Тела запросов юридических эндпоинтов (/legal/*, /admin/withdrawals).
 */

import {
  ArrayMaxSize,
  Equals,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from "class-validator";

/** POST /legal/consents — изменение согласий вошедшего пользователя. */
export class UpdateConsentsDto {
  /** Явное согласие на обработку чувствительных данных в AI-чате (true — дать, false — отозвать). */
  @IsOptional()
  @IsBoolean()
  sensitive?: boolean;

  /** Необязательная рассылка новостей и предложений. */
  @IsOptional()
  @IsBoolean()
  marketing?: boolean;

  /** Принятие текущей версии Terms of Service (для аккаунтов, созданных до неё). */
  @IsOptional()
  @Equals(true)
  acceptTerms?: boolean;
}

/** POST /legal/withdrawals — заявление об отказе от договора. */
export class CreateWithdrawalDto {
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  name!: string;

  @IsEmail()
  @MaxLength(320)
  email!: string;

  /** Номер заказа/платежа или описание договора. */
  @IsString()
  @MinLength(2)
  @MaxLength(300)
  contractRef!: string;

  /** Платёж пользователя, если выбран из списка (только для вошедших). */
  @IsOptional()
  @IsUUID()
  paymentId?: string;

  @IsString()
  @MinLength(10)
  @MaxLength(4000)
  statement!: string;

  @IsOptional()
  @IsString()
  turnstileToken?: string;
}

export const PUBLIC_REPORT_KINDS = ["report", "intimate_image"] as const;

/** POST /legal/reports — жалоба на контент, доступная без аккаунта. */
export class CreatePublicReportDto {
  @IsIn(PUBLIC_REPORT_KINDS)
  kind!: (typeof PUBLIC_REPORT_KINDS)[number];

  /** Ссылка на материал или иное указание, где он находится. */
  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  contentUrl!: string;

  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(10)
  reasons: string[] = [];

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  details?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  email?: string;

  /** Электронная подпись (введённое полное имя) — обязательна для intimate_image. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  signature?: string;

  /** Заявление о добросовестности: публикация без согласия (обязательно для intimate_image). */
  @IsOptional()
  @IsBoolean()
  goodFaith?: boolean;

  @IsOptional()
  @IsString()
  turnstileToken?: string;
}

export const WITHDRAWAL_STATUSES = ["received", "processing", "completed", "rejected"] as const;

/** PATCH /admin/withdrawals/:id */
export class UpdateWithdrawalDto {
  @IsIn(WITHDRAWAL_STATUSES)
  status!: (typeof WITHDRAWAL_STATUSES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  adminNote?: string;
}
