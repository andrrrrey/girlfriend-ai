import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { PrismaService } from "../prisma.service";
import { DemoService } from "../demo/demo.service";
import { CharactersService } from "./characters.service";
import { CreateUserCharacterDto } from "./dto/create-user-character.dto";
import { ensureCharacterSeo } from "./character-seo";
import { parseAgeRange } from "./character-filters";
import { FACET_FIELDS, buildFacetGroups, matchesFacets, type FacetRow } from "./character-facets";
import { aiJobOutputUrl, aiJobUrlToClient } from "../common/media-url";
import { Prisma } from "@prisma/client";

/** Проверка, что строка — UUID (а не SEO-slug). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Сколько картинок листается на карточке персонажа (аватар + последние генерации). */
const PREVIEW_IMAGES = 3;

@Controller("characters")
export class CharactersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly demoService: DemoService,
    private readonly charactersService: CharactersService,
  ) {}

  @Get()
  async listPublic(
    @Query("search") search?: string,
    @Query("gender") gender?: string,
    @Query("style") style?: string,
    @Query("createdBy") createdBy?: string,
    @Query("createdByUserId") createdByUserId?: string,
    @Query("sortBy") sortBy?: string,
    @Query("tags") tags?: string,
    @Query("page") page?: string,
    @Query("limit") limit?: string,
    @Query("mode") mode?: string,
    @Query("ageRange") ageRange?: string,
  ) {
    const where: Prisma.CharacterWhereInput = { deletedAt: null, hiddenAt: null };

    // Режим контента задаёт класс контента: SFW → только nsfw=false,
    // NSFW → только nsfw=true. Без режима (SSR/без параметра) не фильтруем.
    if (mode === "sfw") {
      where.nsfw = false;
    } else if (mode === "nsfw") {
      where.nsfw = true;
    }

    if (search) {
      where.name = { contains: search, mode: "insensitive" };
    }

    const jsonFilters: Prisma.CharacterWhereInput[] = [];
    if (gender) {
      jsonFilters.push({ personality: { path: ["gender"], equals: gender } });
    }
    if (style) {
      // JSON equals регистрозависим, а стиль хранится как выбран в визарде
      // («Realistic», «Semi-real», «2d»/«2D») — сверяем с типичными вариантами.
      const lower = style.toLowerCase();
      const variants = Array.from(
        new Set([style, lower, lower.toUpperCase(), lower.charAt(0).toUpperCase() + lower.slice(1)]),
      );
      jsonFilters.push({ OR: variants.map((v) => ({ personality: { path: ["style"], equals: v } })) });
    }
    // Возраст из предпочтений профиля: personality.age хранится числом или
    // строкой — сравниваем в SQL после приведения к int.
    const ages = parseAgeRange(ageRange);
    if (ages) {
      const rows = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT id FROM characters
        WHERE deleted_at IS NULL
          AND (personality->>'age') ~ '^[0-9]{1,3}$'
          AND (personality->>'age')::int BETWEEN ${ages.min} AND ${ages.max}`);
      jsonFilters.push({ id: { in: rows.map((r) => r.id) } });
    }
    // Фильтры каталога: «группа:значение» — ИЛИ внутри группы, И между группами.
    const selectedFacets = (tags ?? "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 50);
    if (selectedFacets.length > 0) {
      const rows = await this.facetRows(mode);
      jsonFilters.push({ id: { in: rows.filter((r) => matchesFacets(r, selectedFacets)).map((r) => r.id) } });
    }
    if (jsonFilters.length > 0) {
      where.AND = jsonFilters;
    }

    if (createdByUserId) {
      where.createdBy = createdByUserId;
    } else if (createdBy === "platform") {
      where.createdBy = null;
    } else if (createdBy === "community") {
      where.createdBy = { not: null };
    }

    let orderBy: Prisma.CharacterOrderByWithRelationInput = { createdAt: "desc" };
    if (sortBy === "name") {
      orderBy = { name: "asc" };
    } else if (sortBy === "oldest") {
      orderBy = { createdAt: "asc" };
    }

    const take = limit ? parseInt(limit, 10) : 30;
    const skip = page ? (parseInt(page, 10) - 1) * take : 0;

    const [rawItems, total] = await Promise.all([
      this.prisma.character.findMany({
        where,
        select: {
          id: true,
          name: true,
          avatarUrl: true,
          tags: true,
          personality: true,
          createdBy: true,
          createdAt: true,
        },
        orderBy,
        take,
        skip,
      }),
      this.prisma.character.count({ where }),
    ]);

    // Attach creator info for characters created by users
    const creatorIds = [...new Set(rawItems.map((c) => c.createdBy).filter(Boolean) as string[])];
    const creatorsMap = new Map<string, { id: string; nickname: string | null; avatarUrl: string | null }>();
    if (creatorIds.length > 0) {
      const creators = await this.prisma.user.findMany({
        where: { id: { in: creatorIds } },
        select: { id: true, nickname: true, avatarUrl: true },
      });
      for (const c of creators) creatorsMap.set(c.id, c);
    }

    const recentImages = await this.recentImagesByCharacter(rawItems.map((c) => c.id));

    const items = rawItems.map((c) => ({
      ...c,
      isPublic: true,
      systemPrompt: "",
      voiceId: null,
      creator: c.createdBy ? (creatorsMap.get(c.createdBy) ?? null) : null,
      // Картинки для листания на карточке: аватар + последние изображения
      // персонажа (те же источники, что у GET /characters/:id/images).
      previewImages: [...new Set([c.avatarUrl, ...(recentImages.get(c.id) ?? [])].filter((u): u is string => !!u))]
        .slice(0, PREVIEW_IMAGES),
    }));

    return { items, total };
  }

  /**
   * Последние изображения для набора персонажей одним заходом в БД (по
   * PREVIEW_IMAGES - 1 на персонажа): из галереи чатов (Message) и раздела
   * «Генерация» (AiJob), новые первыми. Ошибка не ломает список — пусто.
   */
  private async recentImagesByCharacter(ids: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (ids.length === 0) return out;
    const perChar = PREVIEW_IMAGES - 1;
    try {
      const [msgRows, jobRows] = await Promise.all([
        this.prisma.$queryRaw<{ character_id: string; url: string; created_at: Date }[]>(Prisma.sql`
          SELECT c.id AS character_id, x.url, x.created_at
          FROM unnest(${ids}::uuid[]) AS c(id)
          CROSS JOIN LATERAL (
            SELECT m.media_url AS url, m.created_at
            FROM messages m
            JOIN chat_sessions s ON s.id = m.chat_session_id
            WHERE s.character_id = c.id AND s.deleted_at IS NULL AND s.hidden_from_owner = false
              AND m.type = 'image' AND m.media_url IS NOT NULL AND m.in_gallery = true AND m.deleted_at IS NULL AND m.hidden_at IS NULL
            ORDER BY m.created_at DESC
            LIMIT ${perChar}
          ) x`),
        this.prisma.$queryRaw<{ character_id: string; output: unknown; created_at: Date }[]>(Prisma.sql`
          SELECT c.id AS character_id, x.output, x.created_at
          FROM unnest(${ids}::uuid[]) AS c(id)
          CROSS JOIN LATERAL (
            SELECT j.output, j.created_at
            FROM ai_jobs j
            WHERE j.character_id = c.id AND j.type = 'image' AND j.status = 'completed' AND j.end_user_id IS NULL AND j.hidden_at IS NULL
            ORDER BY j.created_at DESC
            LIMIT ${perChar}
          ) x`),
      ]);
      const rows = [
        ...msgRows.map((r) => ({ id: r.character_id, url: r.url, at: new Date(r.created_at).getTime() })),
        ...jobRows.map((r) => ({ id: r.character_id, url: aiJobUrlToClient(aiJobOutputUrl(r.output)), at: new Date(r.created_at).getTime() })),
      ].sort((a, b) => b.at - a.at);
      for (const r of rows) {
        if (!r.url) continue;
        const list = out.get(r.id) ?? [];
        if (list.length < perChar && !list.includes(r.url)) list.push(r.url);
        out.set(r.id, list);
      }
    } catch {
      // превью необязательны — карточка покажет один аватар
    }
    return out;
  }

  /** Поля для фильтров всех видимых персонажей (без тяжёлых текстов из personality). */
  private async facetRows(mode?: string): Promise<FacetRow[]> {
    const fields = Prisma.join(FACET_FIELDS.map((f) => Prisma.sql`${f}::text, personality->${f}::text`));
    const nsfw = mode === "sfw" ? Prisma.sql`AND nsfw = false` : mode === "nsfw" ? Prisma.sql`AND nsfw = true` : Prisma.empty;
    return this.prisma.$queryRaw<FacetRow[]>(Prisma.sql`
      SELECT id, tags, jsonb_build_object(${fields}) AS personality
      FROM characters
      WHERE deleted_at IS NULL AND hidden_at IS NULL ${nsfw}`);
  }

  /** Структурированные фильтры каталога: группы (раса, хобби, …) и значения с количеством. */
  @Get("filters")
  async getFilters(@Query("mode") mode?: string) {
    return buildFacetGroups(await this.facetRows(mode), mode === "sfw" ? ["kink"] : []);
  }

  @Get("tags")
  async getTags(@Query("mode") mode?: string) {
    // Тот же класс контента, что и в списке (listPublic), — иначе в SFW
    // показывались теги, по которым не найдётся ни одного персонажа.
    const where: Prisma.CharacterWhereInput = { deletedAt: null, hiddenAt: null };
    if (mode === "sfw") where.nsfw = false;
    else if (mode === "nsfw") where.nsfw = true;
    const characters = await this.prisma.character.findMany({
      where,
      select: { tags: true },
    });

    const freq = new Map<string, number>();
    for (const c of characters) {
      for (const tag of c.tags) {
        freq.set(tag, (freq.get(tag) ?? 0) + 1);
      }
    }

    return Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([tag, count]) => ({ tag, count }));
  }

  @Get("my")
  @UseGuards(JwtAuthGuard)
  async listMy(@Req() req: any) {
    return this.prisma.character.findMany({
      where: { createdBy: req.user.id, deletedAt: null, hiddenAt: null },
      select: {
        id: true,
        name: true,
        avatarUrl: true,
        tags: true,
        personality: true,
      },
      orderBy: { createdAt: "desc" },
    });
  }

  /**
   * Stories-лента для главной страницы.
   *
   * Возвращает персонажей в виде кружков. Персонажи, у которых за последние
   * 24 часа в чатах с пользователями были сгенерированы картинки (Message
   * type="image"), помечаются hasActiveStory=true и идут первыми, отсортированные
   * по свежести последней истории. Остальные публичные персонажи идут следом
   * (новые первыми). Через 24 часа история «протухает» — персонаж теряет обводку
   * и уходит в конец списка автоматически (т.к. перестаёт попадать в окно).
   */
  @Get("stories")
  async getStories(@Query("limit") limit?: string, @Query("mode") mode?: string) {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    // Режим контента задаёт класс контента (см. listPublic): SFW → nsfw=false,
    // NSFW → nsfw=true, без режима — без фильтра.
    const nsfwFilter: Prisma.CharacterWhereInput =
      mode === "sfw" ? { nsfw: false } : mode === "nsfw" ? { nsfw: true } : {};

    // Картинки за последние 24 часа с привязкой к персонажу — из двух источников:
    // 1) чаты (Message type="image"), 2) раздел «Генерация» (AiJob с characterId).
    const [recentImages, recentJobs] = await Promise.all([
      this.prisma.message.findMany({
        where: {
          type: "image",
          mediaUrl: { not: null },
          inGallery: true, // фото остаются и после сброса чата
          hiddenAt: null, // скрытое модератором
          createdAt: { gte: since },
          chatSession: { deletedAt: null, hiddenFromOwner: false },
        },
        select: {
          createdAt: true,
          chatSession: { select: { characterId: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.aiJob.findMany({
        where: {
          type: "image",
          status: "completed",
          characterId: { not: null },
          endUserId: null, // медиа клиентов бота владельца (RESELLER) не показываем
          hiddenAt: null,
          createdAt: { gte: since },
        },
        select: { createdAt: true, characterId: true },
        orderBy: { createdAt: "desc" },
      }),
    ]);

    // Агрегируем по персонажу: время последней истории и количество кадров
    const storyMap = new Map<string, { latestAt: Date; count: number }>();
    const bump = (cid: string, at: Date) => {
      const cur = storyMap.get(cid);
      if (cur) {
        cur.count += 1;
        if (at > cur.latestAt) cur.latestAt = at;
      } else {
        storyMap.set(cid, { latestAt: at, count: 1 });
      }
    };
    for (const m of recentImages) bump(m.chatSession.characterId, m.createdAt);
    for (const j of recentJobs) if (j.characterId) bump(j.characterId, j.createdAt);

    const activeIds = [...storyMap.keys()];
    const restTake = limit ? parseInt(limit, 10) : 60;

    const [activeRaw, restRaw] = await Promise.all([
      activeIds.length
        ? this.prisma.character.findMany({
            where: { id: { in: activeIds }, deletedAt: null, hiddenAt: null, avatarUrl: { not: null }, ...nsfwFilter },
            select: { id: true, name: true, avatarUrl: true },
          })
        : Promise.resolve([]),
      this.prisma.character.findMany({
        where: {
          deletedAt: null,
          hiddenAt: null,
          avatarUrl: { not: null },
          ...nsfwFilter,
          ...(activeIds.length ? { id: { notIn: activeIds } } : {}),
        },
        select: { id: true, name: true, avatarUrl: true },
        orderBy: { createdAt: "desc" },
        take: restTake,
      }),
    ]);

    const active = activeRaw
      .map((c) => {
        const story = storyMap.get(c.id)!;
        return {
          ...c,
          hasActiveStory: true,
          storyCount: story.count,
          latestStoryAt: story.latestAt,
        };
      })
      .sort((a, b) => b.latestStoryAt.getTime() - a.latestStoryAt.getTime());

    const rest = restRaw.map((c) => ({
      ...c,
      hasActiveStory: false,
      storyCount: 0,
      latestStoryAt: null as Date | null,
    }));

    return { items: [...active, ...rest] };
  }

  /**
   * Кадры истории конкретного персонажа — картинки из чатов за последние 24 часа.
   * Отсортированы хронологически (старые → новые), как слайды в Instagram Stories.
   */
  @Get(":id/story")
  async getCharacterStory(@Param("id") id: string) {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [character, messages, jobs] = await Promise.all([
      this.prisma.character.findFirst({
        where: { id, deletedAt: null, hiddenAt: null },
        select: { id: true, name: true, avatarUrl: true },
      }),
      this.prisma.message.findMany({
        where: {
          type: "image",
          mediaUrl: { not: null },
          inGallery: true, // фото остаются и после сброса чата
          hiddenAt: null, // скрытое модератором
          createdAt: { gte: since },
          chatSession: { characterId: id, deletedAt: null, hiddenFromOwner: false },
        },
        select: { id: true, mediaUrl: true, content: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      }),
      this.prisma.aiJob.findMany({
        where: {
          type: "image",
          status: "completed",
          characterId: id,
          endUserId: null, // медиа клиентов бота владельца (RESELLER) не показываем
          hiddenAt: null,
          createdAt: { gte: since },
        },
        select: { id: true, output: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      }),
    ]);

    // Объединяем кадры из чатов и из раздела генерации, сортируем по времени.
    const items = [
      ...messages.map((m) => ({ id: m.id, url: m.mediaUrl as string | null, label: m.content || "", createdAt: m.createdAt })),
      ...jobs.map((j) => ({ id: j.id, url: aiJobUrlToClient(aiJobOutputUrl(j.output)), label: "", createdAt: j.createdAt })),
    ]
      .filter((it) => !!it.url && !!character)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

    return { character, items };
  }

  /**
   * Картинки персонажа для попапа на главной: последние 5 изображений,
   * сгенерированных ВСЕМИ пользователями в чатах с этим персонажем,
   * плюс общее количество таких изображений (для счётчика GENERATED).
   *
   * В отличие от /story здесь нет окна «24 часа» — берём за всё время.
   */
  @Get(":id/images")
  async getCharacterImages(@Param("id") id: string) {
    const visible = await this.prisma.character.count({ where: { id, deletedAt: null, hiddenAt: null } });
    if (!visible) return { count: 0, items: [] };
    const msgWhere = {
      type: "image",
      mediaUrl: { not: null },
      inGallery: true, // фото остаются и после сброса чата
          hiddenAt: null, // скрытое модератором
      chatSession: { characterId: id, deletedAt: null, hiddenFromOwner: false },
    } as const;
    const jobWhere = {
      type: "image",
      status: "completed",
      characterId: id,
      endUserId: null, // медиа клиентов бота владельца (RESELLER) не показываем
          hiddenAt: null,
    } as const;

    // Считаем и берём последние картинки из обоих источников: чаты (Message) и
    // раздел «Генерация» (AiJob). Счётчик GENERATED — сумма обоих.
    const [msgCount, jobCount, messages, jobs] = await Promise.all([
      this.prisma.message.count({ where: msgWhere }),
      this.prisma.aiJob.count({ where: jobWhere }),
      this.prisma.message.findMany({
        where: msgWhere,
        select: { id: true, mediaUrl: true, content: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 5,
      }),
      this.prisma.aiJob.findMany({
        where: jobWhere,
        select: { id: true, output: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 5,
      }),
    ]);

    const items = [
      ...messages.map((m) => ({ id: m.id, url: m.mediaUrl as string | null, label: m.content || "", createdAt: m.createdAt })),
      ...jobs.map((j) => ({ id: j.id, url: aiJobUrlToClient(aiJobOutputUrl(j.output)), label: "", createdAt: j.createdAt })),
    ]
      .filter((it) => !!it.url)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, 5);

    return { count: msgCount + jobCount, items };
  }

  /**
   * Данные персонажа для публичной SEO-страницы (/characters/:idOrSlug).
   *
   * Параметр — SEO-slug (personality.slug) ИЛИ UUID (фолбэк для персонажей без
   * slug). Возвращает персонажа + AI-описание (bio/appearance). Описание и slug
   * обычно уже подготовлены заранее (при создании персонажа или бэкфилле); если
   * чего-то нет — генерится здесь как фолбэк (ensureCharacterSeo) и кэшируется.
   *
   * Публичный (без авторизации), как остальные read-методы.
   */
  @Get(":id/seo")
  async getSeo(@Param("id") idOrSlug: string) {
    const select = {
      id: true,
      name: true,
      avatarUrl: true,
      tags: true,
      personality: true,
      createdBy: true,
      createdAt: true,
      isPublic: true,
      voiceId: true,
    } as const;

    const where: Prisma.CharacterWhereInput = UUID_RE.test(idOrSlug)
      ? { id: idOrSlug, deletedAt: null, hiddenAt: null }
      : { personality: { path: ["slug"], equals: idOrSlug }, deletedAt: null, hiddenAt: null };

    let character = await this.prisma.character.findFirst({ where, select });
    if (!character) return null;

    let personality = (character.personality as Record<string, unknown> | null) || {};
    let seo = personality.seo as { bio?: string; appearance?: string } | undefined;

    // Фолбэк: описание/slug ещё не подготовлены — генерим и перечитываем.
    if (!seo || !seo.bio) {
      try {
        await ensureCharacterSeo(this.prisma, character.id);
        const fresh = await this.prisma.character.findFirst({
          where: { id: character.id },
          select,
        });
        if (fresh) {
          character = fresh;
          personality = (fresh.personality as Record<string, unknown> | null) || {};
        }
        seo = (personality.seo as { bio?: string; appearance?: string }) || { bio: "", appearance: "" };
      } catch {
        seo = { bio: "", appearance: "" };
      }
    }

    let creator = null;
    if (character.createdBy) {
      const user = await this.prisma.user.findFirst({
        where: { id: character.createdBy },
        select: { id: true, nickname: true, avatarUrl: true },
      });
      if (user) creator = user;
    }

    return {
      ...character,
      systemPrompt: "",
      creator,
      seo: { bio: seo.bio || "", appearance: seo.appearance || "" },
    };
  }

  @Get(":id")
  async getOne(@Param("id") id: string) {
    const character = await this.prisma.character.findFirst({
      where: { id, deletedAt: null, hiddenAt: null },
      select: {
        id: true,
        name: true,
        avatarUrl: true,
        tags: true,
        personality: true,
        createdBy: true,
        createdAt: true,
        isPublic: true,
        voiceId: true,
      },
    });

    if (!character) return null;

    let creator = null;
    if (character.createdBy) {
      const user = await this.prisma.user.findFirst({
        where: { id: character.createdBy },
        select: { id: true, nickname: true, avatarUrl: true },
      });
      if (user) {
        const [followerCount, likeCount] = await Promise.all([
          this.prisma.follow.count({ where: { followeeId: user.id } }),
          this.prisma.like.count({ where: { userId: user.id } }),
        ]);
        creator = { ...user, followerCount, likeCount };
      }
    }

    return { ...character, systemPrompt: "", creator };
  }

  @Post()
  @UseGuards(JwtAuthGuard)
  async createCharacter(@Req() req: any, @Body() rawDto: CreateUserCharacterDto) {
    await this.demoService.checkCharacterCreation(req.user.id, req.user.subscription);

    // Создание делегируем общему сервису (тот же пайплайн использует автогенерация
    // в админке). Владелец — текущий пользователь.
    return this.charactersService.createFromDto(rawDto, {
      createdBy: req.user.id,
      // Несовершеннолетним принудительно SFW, иначе — выбор пользователя.
      contentMode: req.user.isAdult === false ? "sfw" : rawDto.contentMode,
    });
  }
}
