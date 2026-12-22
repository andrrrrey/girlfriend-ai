/** Админка прямого эфира (роль admin). */

import { Body, Controller, Get, HttpCode, HttpStatus, Post, Put, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { Roles, RolesGuard } from "../auth/guards/roles.guard";
import { UpdateLiveSettingsDto } from "./live-settings.dto";
import { LiveSettingsService } from "./live-settings.service";

@ApiTags("admin-live-stream")
@ApiBearerAuth()
@Controller("admin/live-stream")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles("admin")
export class LiveSettingsController {
  constructor(private readonly settings: LiveSettingsService) {}

  @ApiOperation({ summary: "Live stream settings, relay token is masked" })
  @Get()
  get() {
    return this.settings.describe();
  }

  @ApiOperation({ summary: "Update live stream settings" })
  @Put()
  save(@Req() req: any, @Body() dto: UpdateLiveSettingsDto) {
    return this.settings.save(dto, req.user.id);
  }

  @ApiOperation({ summary: "Check the relay connection with saved settings" })
  @HttpCode(HttpStatus.OK)
  @Post("check")
  check() {
    return this.settings.check();
  }
}
