/**
 * Админка игр-свиданий: список установленных игр, включение/выключение, порядок на витрине
 * и установка/обновление игр загрузкой zip-пакета студии (import/games-upload.service.ts).
 */
import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Put, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";
import type { Request } from "express";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { RolesGuard, Roles } from "../auth/guards/roles.guard";
import { GamesService } from "./games.service";
import { GamesUploadService } from "./import/games-upload.service";

class UpdateGameDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(-1000)
  @Max(1000)
  sort?: number;
}

class StartUploadDto {
  @IsInt()
  @Min(1)
  size!: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;
}

class FinishUploadDto {
  @IsOptional()
  @IsBoolean()
  disabled?: boolean;

  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

// Загрузка пакета — десятки запросов подряд, а общий лимитер считает по IP Next-прокси (на весь сайт).
@ApiTags("admin")
@SkipThrottle()
@Controller("admin/games")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles("admin")
export class GamesAdminController {
  constructor(
    private readonly games: GamesService,
    private readonly upload: GamesUploadService,
  ) {}

  @Get()
  list() {
    return this.games.adminList();
  }

  @Patch(":id")
  update(@Param("id") id: string, @Body() dto: UpdateGameDto) {
    return this.games.adminUpdate(id, dto);
  }

  @ApiOperation({ summary: "Начать загрузку zip-пакета студии: → uploadId и размер куска" })
  @Post("upload")
  startUpload(@Body() dto: StartUploadDto) {
    return this.upload.start(dto);
  }

  @ApiOperation({ summary: "Кусок zip (application/octet-stream), номер с 0" })
  @Put("upload/:uploadId/:index")
  chunk(@Param("uploadId") uploadId: string, @Param("index", ParseIntPipe) index: number, @Req() req: Request) {
    return this.upload.chunk(uploadId, index, req);
  }

  @ApiOperation({ summary: "Все куски загружены — проверить и установить игры (в фоне)" })
  @Post("upload/:uploadId/finish")
  @HttpCode(202)
  finish(@Param("uploadId") uploadId: string, @Body() dto: FinishUploadDto) {
    return this.upload.finish(uploadId, dto);
  }

  @ApiOperation({ summary: "Ход установки пакета" })
  @Get("upload/:uploadId")
  uploadStatus(@Param("uploadId") uploadId: string) {
    return this.upload.status(uploadId);
  }
}
