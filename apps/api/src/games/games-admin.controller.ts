/**
 * Админка игр-свиданий: список установленных игр, включение/выключение, порядок на витрине.
 * Установка и обновление игр — CLI `pnpm --filter api games:import <папка пакета>` (import-games.ts).
 */
import { Body, Controller, Get, Param, Patch, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { IsBoolean, IsInt, IsOptional, Max, Min } from "class-validator";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { RolesGuard, Roles } from "../auth/guards/roles.guard";
import { GamesService } from "./games.service";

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

@ApiTags("admin")
@Controller("admin/games")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles("admin")
export class GamesAdminController {
  constructor(private readonly games: GamesService) {}

  @Get()
  list() {
    return this.games.adminList();
  }

  @Patch(":id")
  update(@Param("id") id: string, @Body() dto: UpdateGameDto) {
    return this.games.adminUpdate(id, dto);
  }
}
