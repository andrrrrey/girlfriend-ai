/**
 * @file blog-cover.service.ts
 * @description Автоматические обложки записей блога.
 *
 * Запись сохранена без обложки → в фоне: LLM придумывает сцену по заголовку и
 * тексту, очередь генерации рисует кадр 16:9 (SFW), ссылка пишется в запись.
 * Загруженную вручную обложку генерация не перезаписывает.
 *
 * Обложки рисуются строго по одной. Очередь живёт в памяти: после рестарта api
 * недоделанное добирается кнопкой «Обложки для записей без картинки» в админке.
 */
import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { loadEnv } from "@repo/config";
import { PrismaService } from "../prisma.service";
import { GenerationService } from "../generation/generation.service";
import { SERVICE_JOB_REASON, aiJobOutputUrl, mediaKeyFromUrl } from "../common/media-url";

const env = loadEnv();
const AI_BASE = `http://${env.AI_HOST}:${env.AI_PORT}`;
const POLL_INTERVAL_MS = 2500;
const POLL_MAX_ATTEMPTS = 140;
/** Столько сбоев подряд — скорее всего баланс или провайдер: очередь останавливаем. */
const MAX_FAILURES_IN_ROW = 3;

const SYSTEM_PROMPT = `You write prompts for an image generator that illustrates blog articles.
Given an article, describe ONE concrete scene that conveys its topic: subject, setting, light, colors, composition.
Rules:
- English, one paragraph, 40-70 words, no lists, no quotes.
- Editorial magazine cover look, wide horizontal framing, cinematic soft light, rich pink and violet accents.
- Strictly safe for work. If people appear, they are clearly adults over 25, fully clothed, in a non-sexual situation.
- No text, letters, logos, user interface, celebrities or real people.
Return only the prompt.`;

export interface BlogCoverStatus {
  queued: number;
  currentId: string | null;
  missing: number;
  lastError: string | null;
}

/** HTML → короткий текст для LLM. */
function plainText(html: string, max: number): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

@Injectable()
export class BlogCoverService {
  private readonly logger = new Logger(BlogCoverService.name);
  private readonly queue: { postId: string; adminId: string; replace: boolean }[] = [];
  private currentId: string | null = null;
  private running = false;
  private lastError: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly generation: GenerationService,
  ) {}

  /** Ставит запись в очередь; replace — нарисовать новую вместо имеющейся. */
  enqueue(postId: string, adminId: string, replace = false): void {
    if (this.currentId === postId || this.queue.some((q) => q.postId === postId)) return;
    this.queue.push({ postId, adminId, replace });
    void this.run();
  }

  async regenerate(postId: string, adminId: string): Promise<BlogCoverStatus> {
    const post = await this.prisma.blogPost.findFirst({ where: { id: postId, deletedAt: null }, select: { id: true } });
    if (!post) throw new NotFoundException("Blog post not found");
    this.enqueue(postId, adminId, true);
    return this.status();
  }

  /** Все записи без обложки: сначала опубликованные и новые. */
  async enqueueMissing(adminId: string): Promise<BlogCoverStatus> {
    const posts = await this.prisma.blogPost.findMany({
      where: { deletedAt: null, OR: [{ coverImageUrl: null }, { coverImageUrl: "" }] },
      orderBy: [{ isPublished: "desc" }, { createdAt: "desc" }],
      select: { id: true },
    });
    for (const p of posts) this.enqueue(p.id, adminId);
    return this.status();
  }

  /** Остановить очередь; рисующаяся сейчас обложка доделается. */
  async stop(): Promise<BlogCoverStatus> {
    this.queue.length = 0;
    return this.status();
  }

  async status(): Promise<BlogCoverStatus> {
    const missing = await this.prisma.blogPost.count({
      where: { deletedAt: null, OR: [{ coverImageUrl: null }, { coverImageUrl: "" }] },
    });
    return { queued: this.queue.length, currentId: this.currentId, missing, lastError: this.lastError };
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    let failures = 0;
    try {
      for (let task = this.queue.shift(); task; task = this.queue.shift()) {
        this.currentId = task.postId;
        try {
          await this.generateCover(task.postId, task.adminId, task.replace);
          failures = 0;
          this.lastError = null;
        } catch (err) {
          failures++;
          this.lastError = (err as Error).message;
          this.logger.error(`blog cover for post ${task.postId} failed: ${this.lastError}`);
          if (failures >= MAX_FAILURES_IN_ROW) {
            this.logger.error(`blog covers stopped after ${failures} failures in a row, dropped ${this.queue.length}`);
            this.queue.length = 0;
          }
        } finally {
          this.currentId = null;
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async generateCover(postId: string, adminId: string, replace: boolean): Promise<void> {
    const post = await this.prisma.blogPost.findFirst({
      where: { id: postId, deletedAt: null },
      select: { title: true, excerpt: true, content: true, category: true, coverImageUrl: true },
    });
    if (!post || (post.coverImageUrl && !replace)) return;

    const prompt = await this.buildPrompt(post);
    const [model] = await this.generation.getImageStyles();
    const provider = model?.provider ?? "civitai";
    const { jobId } = await this.generation.createImageJob(
      adminId,
      {
        prompt,
        aspectRatio: "16:9",
        contentMode: "sfw",
        model: model?.id,
        provider,
        ...(provider === "civitai" ? { generationStyle: "realism" } : {}),
      },
      { billable: false },
    );
    // Служебная картинка: не должна попасть в галерею сайта. Само задание остаётся для учёта расходов.
    await this.prisma.aiJob.update({
      where: { id: jobId },
      data: { hiddenAt: new Date(), hiddenReason: SERVICE_JOB_REASON },
    });

    const url = await this.waitForImage(jobId);
    const key = mediaKeyFromUrl(url);
    const coverImageUrl = key ? `/api-proxy/media/stream?key=${encodeURIComponent(key)}` : url;
    // Пока рисовали, админ мог загрузить свою обложку — её не трогаем.
    const saved = await this.prisma.blogPost.updateMany({
      where: {
        id: postId,
        deletedAt: null,
        OR: replace
          ? [{ coverImageUrl: post.coverImageUrl }]
          : [{ coverImageUrl: null }, { coverImageUrl: "" }],
      },
      data: { coverImageUrl },
    });
    this.logger.log(`blog cover for post ${postId}: ${saved.count ? "saved" : "skipped, cover was set manually"}`);
  }

  private async waitForImage(jobId: string): Promise<string> {
    for (let i = 0; i < POLL_MAX_ATTEMPTS; i++) {
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
      const job = await this.prisma.aiJob.findUnique({ where: { id: jobId }, select: { status: true, output: true, error: true } });
      if (!job) throw new Error("image job disappeared");
      if (job.status === "failed") throw new Error(job.error || "image generation failed");
      if (job.status === "completed") {
        const url = aiJobOutputUrl(job.output);
        if (!url) throw new Error("image job completed without url");
        return url;
      }
    }
    throw new Error("image generation timed out");
  }

  /** Сцена по статье; если LLM недоступен — нейтральный шаблон по категории. */
  private async buildPrompt(post: { title: string; excerpt: string | null; content: string; category: string }): Promise<string> {
    try {
      const res = await fetch(`${AI_BASE}/ai/text/completion`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          system: SYSTEM_PROMPT,
          prompt: `Category: ${post.category}\nTitle: ${post.title}\nSummary: ${post.excerpt ?? ""}\nArticle: ${plainText(post.content, 1500)}`,
          maxTokens: 400,
        }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error(`AI service error ${res.status}`);
      const text = ((await res.json()) as { content?: string }).content?.replace(/\s+/g, " ").trim();
      if (text && text.length > 40) return text.slice(0, 900);
      throw new Error("empty prompt");
    } catch (err) {
      this.logger.warn(`blog cover prompt fallback: ${(err as Error).message}`);
      return FALLBACK_PROMPTS[post.category] ?? FALLBACK_PROMPTS["News"]!;
    }
  }
}

const FALLBACK_LOOK = "editorial magazine cover, wide horizontal framing, cinematic soft light, pink and violet accents, no text";
const FALLBACK_PROMPTS: Record<string, string> = {
  News: `Modern city skyline at dusk seen through a large window, a phone glowing on a wooden desk, ${FALLBACK_LOOK}`,
  Updates: `Tidy creative studio desk with a laptop, colorful light reflections and a cup of coffee, ${FALLBACK_LOOK}`,
  AI: `Abstract flowing ribbons of light forming a delicate neural network in dark space, ${FALLBACK_LOOK}`,
  Relationship: `Two coffee cups on a cafe table by a rainy window, warm evening lights outside, ${FALLBACK_LOOK}`,
};
