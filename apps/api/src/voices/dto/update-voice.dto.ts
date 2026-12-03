import {
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MinLength,
} from "class-validator";
import { IsLangMap } from "./lang-map.validator";

/** DTO частичного обновления голоса (`PATCH /admin/voices/:id`). */
export class UpdateVoiceDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  name?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  voiceId?: string;

  @IsOptional()
  @IsInt()
  order?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  /** Стабильный код (латиница), по нему названы файлы образцов. */
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9_-]+$/)
  code?: string | null;

  /** Описание по языкам сайта: { en, ru, de, fr }. */
  @IsOptional()
  @IsLangMap()
  description?: Record<string, string>;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  /** URL образцов по языкам сайта: { en, ru, de, fr }. */
  @IsOptional()
  @IsLangMap()
  samples?: Record<string, string>;
}
