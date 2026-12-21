import { IsArray, ArrayMaxSize, ArrayMinSize, IsIn, IsOptional, IsString, IsUUID, MaxLength } from "class-validator";

export const MODERATION_ACTIONS = ["hide", "restore", "delete"] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

export class ModerateContentDto {
  /** hide — скрыть от всех; restore — вернуть; delete — удалить навсегда (только из скрытых). */
  @IsIn(MODERATION_ACTIONS as unknown as string[])
  action!: ModerationAction;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  ids!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
