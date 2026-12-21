/**
 * @file content-moderation.service.ts
 * @description Модерация контента: персонажи, фото и видео.
 *
 * Порядок работы модератора: скрыть (hidden_at) → вернуть или удалить. Скрытое не
 * видит никто, включая автора: hidden_at исключается во всех пользовательских
 * выборках. Удаление возможно только из скрытых, случайным кликом не удалить.
 *  - персонаж: удаление — обычное мягкое (deleted_at), hidden_at остаётся;
 *  - фото/видео: удаление стирает файл из хранилища (removed_at), вернуть нельзя.
 *
 * Одно медиа может лежать в нескольких местах: исходное задание, его копии из общего
 * кэша (cached_from / тот же URL), сообщения в чатах и вариант кэша. Действие
 * применяется ко всем сразу — иначе «скрытый» кадр остался бы у других.
 */
import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../../prisma.service";
import { GenerationService } from "../../generation/generation.service";
import { S3Service } from "../../s3/s3.service";
import { SERVICE_JOB_REASON, aiJobOutputUrl, mediaKeyFromUrl } from "../../common/media-url";
import type { ModerateContentDto } from "./content-moderation.dto";

export type ModerationStatus = "visible" | "reported" | "hidden" | "deleted";
export type ModerationKind = "character" | "image" | "video";

interface ListParams {
  kind: ModerationKind;
  status: ModerationStatus;
  search?: string;
  page: number;
  limit: number;
}

export interface ModerationItem {
  id: string;
  kind: ModerationKind;
  title: string;
  description: string;
  previewUrl: string | null;
  author: string | null;
  nsfw: boolean;
  createdAt: Date;
  hiddenAt: Date | null;
  hiddenReason: string | null;
  hiddenByName: string | null;
  openReports: number;
}

/** Без служебных картинок (обложки блога); NULL в SQL нужно разрешить отдельно. */
const NOT_SERVICE: Prisma.AiJobWhereInput = {
  OR: [{ hiddenReason: null }, { hiddenReason: { not: SERVICE_JOB_REASON } }],
};

@Injectable()
export class ContentModerationService {
  private readonly logger = new Logger(ContentModerationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly generation: GenerationService,
    private readonly s3: S3Service,
  ) {}

  /** Счётчики для вкладок. */
  async summary() {
    const media = { status: "completed", type: { in: ["image", "video"] }, endUserId: null, cachedFrom: null };
    const [hiddenCharacters, hiddenMedia, openReports] = await Promise.all([
      this.prisma.character.count({ where: { hiddenAt: { not: null }, deletedAt: null } }),
      this.prisma.aiJob.count({ where: { ...media, ...NOT_SERVICE, hiddenAt: { not: null }, removedAt: null } }),
      this.prisma.report.count({ where: { status: "open" } }),
    ]);
    return { hiddenCharacters, hiddenMedia, openReports };
  }

  async list(params: ListParams): Promise<{ items: ModerationItem[]; total: number }> {
    const reportedIds = params.status === "reported" ? await this.reportedIds() : undefined;
    return params.kind === "character" ? this.listCharacters(params, reportedIds) : this.listMedia(params, reportedIds);
  }

  private async listCharacters({ status, search, page, limit }: ListParams, reportedIds?: string[]) {
    const where: Prisma.CharacterWhereInput = {
      hiddenAt: status === "visible" || status === "reported" ? null : { not: null },
      deletedAt: status === "deleted" ? { not: null } : null,
      ...(reportedIds ? { id: { in: reportedIds } } : {}),
      ...(search ? { name: { contains: search, mode: "insensitive" } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.character.findMany({
        where,
        orderBy: status === "hidden" || status === "deleted" ? { hiddenAt: "desc" } : { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true, name: true, avatarUrl: true, personality: true, nsfw: true, createdBy: true,
          createdAt: true, hiddenAt: true, hiddenBy: true, hiddenReason: true,
        },
      }),
      this.prisma.character.count({ where }),
    ]);
    const [names, reports] = await Promise.all([
      this.userNames(rows.flatMap((r) => [r.createdBy, r.hiddenBy])),
      this.reportCounts(rows.map((r) => r.id)),
    ]);
    const items = await Promise.all(rows.map(async (r): Promise<ModerationItem> => {
      const p = (r.personality ?? {}) as Record<string, any>;
      const description = [p.description, p.bio, p.seo?.bio, p.lifeStory].find((x) => typeof x === "string" && x.trim()) ?? "";
      return {
        id: r.id,
        kind: "character",
        title: r.name,
        description: String(description).slice(0, 400),
        previewUrl: (await this.generation.toClientMediaUrl(r.avatarUrl)) ?? r.avatarUrl,
        author: r.createdBy ? (names.get(r.createdBy) ?? null) : null,
        nsfw: r.nsfw,
        createdAt: r.createdAt,
        hiddenAt: r.hiddenAt,
        hiddenReason: r.hiddenReason,
        hiddenByName: r.hiddenBy ? (names.get(r.hiddenBy) ?? null) : null,
        openReports: reports.get(r.id) ?? 0,
      };
    }));
    return { items, total };
  }

  private async listMedia({ kind, status, search, page, limit }: ListParams, reportedIds?: string[]) {
    const where: Prisma.AiJobWhereInput = {
      type: kind,
      status: "completed",
      endUserId: null,
      AND: [NOT_SERVICE],
      cachedFrom: null, // копии из кэша модерируются вместе с исходным кадром
      hiddenAt: status === "visible" || status === "reported" ? null : { not: null },
      ...(status === "deleted" ? { removedAt: { not: null } } : { removedAt: null }),
      ...(reportedIds ? { id: { in: reportedIds } } : {}),
      ...(search
        ? {
            OR: [
              { character: { name: { contains: search, mode: "insensitive" as const } } },
              { user: { nickname: { contains: search, mode: "insensitive" as const } } },
              { input: { path: ["prompt"], string_contains: search } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.aiJob.findMany({
        where,
        orderBy: status === "hidden" || status === "deleted" ? { hiddenAt: "desc" } : { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true, input: true, output: true, nsfw: true, createdAt: true, hiddenAt: true, hiddenBy: true, hiddenReason: true,
          user: { select: { nickname: true } },
          character: { select: { name: true } },
        },
      }),
      this.prisma.aiJob.count({ where }),
    ]);
    const [names, reports] = await Promise.all([
      this.userNames(rows.map((r) => r.hiddenBy)),
      this.reportCounts(rows.map((r) => r.id)),
    ]);
    const items = await Promise.all(rows.map(async (r): Promise<ModerationItem> => {
      const url = aiJobOutputUrl(r.output);
      const prompt = (r.input as Record<string, unknown> | null)?.["prompt"];
      return {
        id: r.id,
        kind,
        title: r.character?.name ?? "Без персонажа",
        description: typeof prompt === "string" ? prompt.slice(0, 400) : "",
        // У удалённого файла уже нет в хранилище.
        previewUrl: status === "deleted" ? null : ((await this.generation.toClientMediaUrl(url)) ?? url),
        author: r.user?.nickname ?? null,
        nsfw: r.nsfw,
        createdAt: r.createdAt,
        hiddenAt: r.hiddenAt,
        hiddenReason: r.hiddenReason,
        hiddenByName: r.hiddenBy ? (names.get(r.hiddenBy) ?? null) : null,
        openReports: reports.get(r.id) ?? 0,
      };
    }));
    return { items, total };
  }

  // ─── Действия ──────────────────────────────────────────────

  async moderateCharacters(moderatorId: string, dto: ModerateContentDto): Promise<{ updated: number }> {
    const now = new Date();
    const { action, ids } = dto;
    const res =
      action === "hide"
        ? await this.prisma.character.updateMany({
            where: { id: { in: ids }, hiddenAt: null, deletedAt: null },
            data: { hiddenAt: now, hiddenBy: moderatorId, hiddenReason: dto.reason?.trim() || null },
          })
        : action === "restore"
          ? await this.prisma.character.updateMany({
              where: { id: { in: ids }, hiddenAt: { not: null }, deletedAt: null },
              data: { hiddenAt: null, hiddenBy: null, hiddenReason: null },
            })
          : await this.prisma.character.updateMany({
              where: { id: { in: ids }, hiddenAt: { not: null }, deletedAt: null },
              data: { deletedAt: now },
            });
    return this.done(action, "character", ids, moderatorId, res.count);
  }

  async moderateMedia(moderatorId: string, dto: ModerateContentDto): Promise<{ updated: number }> {
    const { action } = dto;
    const roots = await this.prisma.aiJob.findMany({
      where: {
        id: { in: dto.ids },
        type: { in: ["image", "video"] },
        removedAt: null,
        hiddenAt: action === "hide" ? null : { not: null },
      },
      select: { id: true, output: true, cachedFrom: true },
    });
    if (roots.length === 0) return this.done(action, "media", dto.ids, moderatorId, 0);

    const urls = [...new Set(roots.map((r) => aiJobOutputUrl(r.output)).filter((u): u is string => !!u))];
    const sourceIds = [...new Set(roots.flatMap((r) => [r.id, r.cachedFrom]).filter((x): x is string => !!x))];
    const family = await this.prisma.aiJob.findMany({
      where: {
        OR: [
          { id: { in: sourceIds } },
          { cachedFrom: { in: sourceIds } },
          ...urls.map((u) => ({ output: { path: ["url"], equals: u } })),
        ],
      },
      select: { id: true },
    });
    const jobIds = [...new Set([...roots.map((r) => r.id), ...family.map((f) => f.id)])];
    const messageWhere: Prisma.MessageWhereInput = {
      type: { in: ["image", "video"] },
      externalId: { in: jobIds.map((id) => `aijob:${id}`) },
    };
    const now = new Date();

    if (action === "delete") {
      await this.prisma.aiJob.updateMany({ where: { id: { in: jobIds } }, data: { removedAt: now } });
      await this.deleteFiles(urls);
    } else {
      const hide = action === "hide";
      await this.prisma.$transaction([
        this.prisma.aiJob.updateMany({
          where: { id: { in: jobIds }, removedAt: null },
          data: hide
            ? { hiddenAt: now, hiddenBy: moderatorId, hiddenReason: dto.reason?.trim() || null }
            : { hiddenAt: null, hiddenBy: null, hiddenReason: null },
        }),
        this.prisma.message.updateMany({ where: messageWhere, data: { hiddenAt: hide ? now : null } }),
        // Скрытый кадр больше не выдаётся из общего кэша другим пользователям.
        this.prisma.mediaAsset.updateMany({ where: { sourceJobId: { in: jobIds } }, data: { moderation: hide ? "blocked" : "ok" } }),
      ]);
    }
    return this.done(action, "media", dto.ids, moderatorId, roots.length);
  }

  /** Стирает файлы из хранилища; файл, который служит аватаром персонажа, не трогаем. */
  private async deleteFiles(urls: string[]): Promise<void> {
    for (const url of urls) {
      const key = mediaKeyFromUrl(url);
      if (!key) continue;
      try {
        const inUse = await this.prisma.character.count({
          where: { deletedAt: null, OR: [{ avatarUrl: { contains: key } }, { avatarUrl: { contains: encodeURIComponent(key) } }] },
        });
        if (inUse) {
          this.logger.warn(`media file kept: used as character avatar (${key})`);
          continue;
        }
        await this.s3.deleteObject(key);
      } catch (err) {
        // Кадр уже недоступен пользователям; недоудалённый файл видно в логах.
        this.logger.error(`failed to delete media file ${key}: ${(err as Error).message}`);
      }
    }
  }

  private done(action: string, kind: string, ids: string[], moderatorId: string, updated: number) {
    this.logger.log(`moderation ${action} ${kind} by=${moderatorId} updated=${updated} ids=${ids.join(",")}`);
    if (updated === 0) throw new BadRequestException("Нет подходящих элементов: список устарел, обновите страницу");
    return { updated };
  }

  // ─── Вспомогательное ───────────────────────────────────────

  private async reportedIds(): Promise<string[]> {
    const rows = await this.prisma.report.findMany({
      where: { status: "open", targetId: { not: null } },
      select: { targetId: true },
      distinct: ["targetId"],
      orderBy: { createdAt: "desc" },
      take: 1000,
    });
    return rows.map((r) => r.targetId!).filter(Boolean);
  }

  private async reportCounts(ids: string[]): Promise<Map<string, number>> {
    if (!ids.length) return new Map();
    const rows = await this.prisma.report.groupBy({
      by: ["targetId"],
      where: { status: "open", targetId: { in: ids } },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.targetId!, r._count._all]));
  }

  /** Ники без email: модератору личные данные пользователей не нужны. */
  private async userNames(ids: (string | null)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    if (!unique.length) return new Map();
    const users = await this.prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, nickname: true } });
    return new Map(users.map((u) => [u.id, u.nickname ?? `id ${u.id.slice(0, 8)}`]));
  }
}
