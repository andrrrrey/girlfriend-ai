/**
 * @file content-moderation.controller.ts
 * @description Модерация контента (роли admin и moderator).
 *
 *   GET  /admin/moderation/summary     — счётчики
 *   GET  /admin/moderation/items       — ?kind=character|image|video&status=visible|reported|hidden|deleted
 *   POST /admin/moderation/characters  — { action: hide|restore|delete, ids, reason? }
 *   POST /admin/moderation/media       — то же для фото и видео
 */
import { Body, Controller, Get, HttpCode, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard";
import { Roles, RolesGuard } from "../../auth/guards/roles.guard";
import { ContentModerationService, type ModerationKind, type ModerationStatus } from "./content-moderation.service";
import { ModerateContentDto } from "./content-moderation.dto";

const KINDS: ModerationKind[] = ["character", "image", "video"];
const STATUSES: ModerationStatus[] = ["visible", "reported", "hidden", "deleted"];

@ApiTags("admin-moderation")
@ApiBearerAuth()
@Controller("admin/moderation")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles("admin", "moderator")
export class ContentModerationController {
  constructor(private readonly moderation: ContentModerationService) {}

  @ApiOperation({ summary: "Moderation counters" })
  @Get("summary")
  async summary() {
    return this.moderation.summary();
  }

  @ApiOperation({ summary: "Content list for moderation" })
  @Get("items")
  async items(
    @Query("kind") kind?: string,
    @Query("status") status?: string,
    @Query("search") search?: string,
    @Query("page") page?: string,
    @Query("limit") limit?: string,
  ) {
    return this.moderation.list({
      kind: KINDS.find((k) => k === kind) ?? "character",
      status: STATUSES.find((s) => s === status) ?? "visible",
      search: search?.trim().slice(0, 100) || undefined,
      page: Math.max(parseInt(page ?? "", 10) || 1, 1),
      limit: Math.min(Math.max(parseInt(limit ?? "", 10) || 30, 1), 100),
    });
  }

  @ApiOperation({ summary: "Hide, restore or delete characters" })
  @Post("characters")
  @HttpCode(200)
  async characters(@Req() req: any, @Body() dto: ModerateContentDto) {
    return this.moderation.moderateCharacters(req.user.id, dto);
  }

  @ApiOperation({ summary: "Hide, restore or delete images and videos" })
  @Post("media")
  @HttpCode(200)
  async media(@Req() req: any, @Body() dto: ModerateContentDto) {
    return this.moderation.moderateMedia(req.user.id, dto);
  }
}
