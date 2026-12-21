import { loadEnv } from "@repo/config";
import { S3Service } from "../s3/s3.service";

const env = loadEnv();

/**
 * URL результата генерации (AiJob.output.url хранится как прямой публичный S3
 * URL) → клиентский путь через media-прокси, как у Message.mediaUrl. Так сторис
 * одинаково отображает картинки из чатов и из раздела «Генерация».
 */
export function aiJobUrlToClient(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith("/api-proxy") || url.startsWith("/media")) return url;
  const publicBase = env.S3_PUBLIC_URL || env.S3_ENDPOINT;
  if (publicBase) {
    const key = S3Service.extractKeyFromUrl(url, publicBase, env.S3_BUCKET ?? "media");
    if (key) return `/api-proxy/media/stream?key=${encodeURIComponent(key)}`;
  }
  if (url.startsWith("http://") || url.startsWith("https://")) {
    return `/api-proxy/media/proxy?url=${encodeURIComponent(url)}`;
  }
  return url;
}

/** Достаёт url из AiJob.output (Json). */
export function aiJobOutputUrl(output: unknown): string | null {
  if (output && typeof output === "object" && typeof (output as Record<string, unknown>).url === "string") {
    return (output as Record<string, string>).url;
  }
  return null;
}

/** Ключ объекта в нашем S3 по любой форме URL (прямой, media-прокси); null — файл не наш. */
export function mediaKeyFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = /\/media\/stream\?(?:.*&)?key=([^&]+)/.exec(url);
  if (m) return decodeURIComponent(m[1]!);
  const publicBase = env.S3_PUBLIC_URL || env.S3_ENDPOINT;
  return publicBase ? S3Service.extractKeyFromUrl(url, publicBase, env.S3_BUCKET ?? "media") : null;
}

/**
 * hiddenReason служебных генераций (обложки блога): в галерею и в раздел модерации
 * они не попадают, но остаются в учёте расходов.
 */
export const SERVICE_JOB_REASON = "service";
