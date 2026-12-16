/**
 * Доступ к чек-листу тестирования по отдельной ссылке, без входа в админку.
 *
 * Ссылка вида `/qa/<ключ>`; ключ хранится в AppSetting `QA_CHECKLIST_KEY`
 * (создаётся и меняется на странице /admin/qa-checklist). Пустой ключ —
 * ссылка выключена.
 */
import { Controller, ForbiddenException, Get, Param } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { timingSafeEqual } from "crypto";
import { PrismaService } from "../prisma.service";

export const QA_CHECKLIST_KEY_SETTING = "QA_CHECKLIST_KEY";

@Controller("qa")
export class QaController {
  constructor(private readonly prisma: PrismaService) {}

  /** `GET /qa/checklist/:key` — 200 `{ ok: true }`, если ключ верный, иначе 403. */
  @Get("checklist/:key")
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  async checkAccess(@Param("key") key: string) {
    const row = await this.prisma.appSetting.findUnique({ where: { key: QA_CHECKLIST_KEY_SETTING } });
    const expected = row?.value?.trim() || "";
    if (!expected || !key) throw new ForbiddenException("Invalid link");
    const a = Buffer.from(key);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new ForbiddenException("Invalid link");
    return { ok: true };
  }
}
