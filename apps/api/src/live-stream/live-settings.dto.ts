/** Тело PUT /admin/live-stream. */

import { IsBoolean, IsOptional, IsString, IsUUID, Matches, MaxLength } from "class-validator";

/** Сайт открыт по https, поэтому http-видео браузер заблокирует; http — только для локальной проверки. */
const VIDEO_URL = /^$|^https:\/\/\S+$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/\S*$/;

export class UpdateLiveSettingsDto {
  @IsBoolean()
  enabled!: boolean;

  @Matches(/^$|^https?:\/\/[^\s/]+/, { message: "Адрес relay-kit должен начинаться с http:// или https://" })
  @MaxLength(500)
  relayBaseUrl!: string;

  /** Только на запись; пустое значение не меняет сохранённый токен. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  relayToken?: string;

  @Matches(/^\/[\w./-]+$/, { message: "Имя потока выглядит так: /live/unity" })
  @MaxLength(200)
  streamPath!: string;

  @Matches(VIDEO_URL, { message: "Ссылка на видео должна начинаться с https://" })
  @MaxLength(500)
  flvUrl!: string;

  @Matches(VIDEO_URL, { message: "Ссылка на видео для iPhone должна начинаться с https://" })
  @MaxLength(500)
  hlsUrl!: string;

  @IsOptional()
  @IsUUID()
  characterId?: string | null;
}
