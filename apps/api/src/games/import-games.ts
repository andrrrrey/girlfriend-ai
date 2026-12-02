/**
 * Установка и обновление игр из пакета студии квестов — из командной строки.
 * Обычный путь — загрузка zip в админке (вкладка «Игры»); CLI — для разработки и ручных случаев.
 *
 *   pnpm --filter api games:import <папка пакета | пакет.zip> [--only <id>] [--disabled] [--force]
 *   в собранном образе api:  node dist/games/import-games.js <…>
 *
 * Что делает — см. import/package-import.ts.
 */
import { promises as fs } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { PrismaClient } from "@prisma/client";
import { importPackage, type GameStore } from "./import/package-import";
import { extractGamesPackage } from "./import/zip";

function args() {
  const a = process.argv.slice(2);
  const root = a.find((x) => !x.startsWith("--") && a[a.indexOf(x) - 1] !== "--only");
  const only = a.includes("--only") ? a[a.indexOf("--only") + 1] : undefined;
  if (!root) {
    console.error("Использование: games:import <папка пакета | пакет.zip> [--only <id>] [--disabled] [--force]");
    process.exit(2);
  }
  return { root: resolve(root), only, disabled: a.includes("--disabled"), force: a.includes("--force") };
}

async function main() {
  const { root, only, disabled, force } = args();
  const { S3_ENDPOINT, S3_ACCESS_KEY, S3_SECRET_KEY, S3_REGION } = process.env;
  const bucket = process.env.S3_BUCKET || "media";
  if (!S3_ENDPOINT || !S3_ACCESS_KEY || !S3_SECRET_KEY) throw new Error("S3 не настроен (S3_ENDPOINT/S3_ACCESS_KEY/S3_SECRET_KEY)");
  const s3 = new S3Client({
    endpoint: S3_ENDPOINT,
    region: S3_REGION || "auto",
    credentials: { accessKeyId: S3_ACCESS_KEY, secretAccessKey: S3_SECRET_KEY },
    forcePathStyle: true,
  });
  const store: GameStore = {
    async exists(key) {
      try {
        await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return true;
      } catch {
        return false;
      }
    },
    async put(key, body, contentType, cacheControl) {
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType, CacheControl: cacheControl }));
    },
  };

  let dir = root;
  let tmp: string | null = null;
  if ((await fs.stat(root)).isFile()) {
    tmp = await fs.mkdtemp(join(tmpdir(), "games-import-"));
    console.log("распаковка…");
    dir = await extractGamesPackage(root, tmp);
  }
  const prisma = new PrismaClient();
  try {
    const res = await importPackage(
      dir,
      { store, prisma },
      {
        only, disabled, force,
        log: (l) => console.log(l),
        progress: (stage, done, total) =>
          process.stdout.write(`  ${stage === "check" ? "проверено" : "залито"} ${done}/${total}${done === total ? "\n" : "\r"}`),
      },
    );
    if (res.failed.length) {
      console.error(`Готово с ошибками: ${res.failed.length} игр не установлено`);
      process.exitCode = 1;
    } else {
      console.log("Готово");
    }
  } finally {
    await prisma.$disconnect();
    if (tmp) await fs.rm(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
