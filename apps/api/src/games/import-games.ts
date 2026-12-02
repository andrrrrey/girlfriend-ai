/**
 * Установка и обновление игр из пакета студии квестов (см. ИНСТРУКЦИЯ.md пакета, п. 4.8).
 *
 *   pnpm --filter api games:import <папка пакета> [--only <id>] [--disabled] [--force]
 *
 * Пакет — распакованный zip (index.json, games/<id>/…). Для каждой игры:
 *   1. проверка целостности: каждый файл из game.json есть, размер и sha256 совпадают; все пути play.<lang>.json
 *      ведут на файлы пакета (то же, что check_package.py);
 *   2. заливка в S3 под games/<id>/<version>/… (уже залитая версия пропускается — версия = отпечаток содержимого);
 *   3. переключение активной версии в таблице games; прежняя версия остаётся доступной (prevVersion).
 * Код сайта менять не нужно, пока format в game.json равен 1.
 */
import { createHash } from "crypto";
import { promises as fs } from "fs";
import { join, resolve, sep } from "path";
import { HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { PrismaClient } from "@prisma/client";
import type { GameFile, GameManifest, PlayData } from "./game-types";

const SUPPORTED_FORMAT = 1;
const CONCURRENCY = 8;
const COMPLETE_MARK = ".complete";
const MIME: Record<string, string> = {
  webp: "image/webp",
  png: "image/png",
  jpg: "image/jpeg",
  mp4: "video/mp4",
  mp3: "audio/mpeg",
  json: "application/json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
};

interface IndexJson {
  format: number;
  games: { id: string; version: string; path: string; title?: Record<string, string> }[];
}

function args() {
  const a = process.argv.slice(2);
  const root = a.find((x) => !x.startsWith("--") && a[a.indexOf(x) - 1] !== "--only");
  const only = a.includes("--only") ? a[a.indexOf("--only") + 1] : undefined;
  if (!root) {
    console.error("Использование: games:import <папка пакета> [--only <id>] [--disabled] [--force]");
    process.exit(2);
  }
  return { root: resolve(root), only, disabled: a.includes("--disabled"), force: a.includes("--force") };
}

async function readJson<T>(p: string): Promise<T> {
  return JSON.parse(await fs.readFile(p, "utf-8")) as T;
}

async function sha256(p: string): Promise<string> {
  return createHash("sha256").update(await fs.readFile(p)).digest("hex");
}

function inside(dir: string, rel: string): string {
  const p = resolve(dir, rel);
  if (!p.startsWith(dir + sep)) throw new Error(`путь вне папки игры: ${rel}`);
  return p;
}

/** Все пути медиа, на которые ссылается play.<lang>.json. */
function playPaths(play: PlayData): string[] {
  const out: string[] = [];
  out.push(...Object.values(play.images || {}));
  for (const list of Object.values(play.variants || {})) out.push(...list);
  for (const v of Object.values(play.videos || {})) out.push(v.src, ...(v.poster ? [v.poster] : []));
  for (const files of Object.values(play.audio || {})) out.push(...Object.values(files));
  return out;
}

async function checkGame(dir: string, m: GameManifest & { files: GameFile[] }): Promise<string[]> {
  const errors: string[] = [];
  if (m.format !== SUPPORTED_FORMAT) errors.push(`format ${m.format} не поддерживается (нужен ${SUPPORTED_FORMAT})`);
  if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(m.id)) errors.push(`недопустимый id: ${m.id}`);
  if (!/^v[a-z0-9]{4,40}$/.test(m.version)) errors.push(`недопустимая версия: ${m.version}`);
  const listed = new Set(m.files.map((f) => f.path));
  let done = 0;
  for (const f of m.files) {
    const p = inside(dir, f.path);
    const st = await fs.stat(p).catch(() => null);
    if (!st?.isFile()) errors.push(`нет файла ${f.path}`);
    else if (st.size !== f.bytes || (await sha256(p)) !== f.sha256) errors.push(`файл изменён или повреждён: ${f.path}`);
    if (++done % 200 === 0) process.stdout.write(`  проверено ${done}/${m.files.length}\r`);
  }
  for (const [lang, rel] of Object.entries(m.entry)) {
    if (!listed.has(rel)) errors.push(`${lang}: ${rel} нет в списке файлов`);
    const play = await readJson<PlayData>(inside(dir, rel)).catch(() => null);
    if (!play) {
      errors.push(`${lang}: не читается ${rel}`);
      continue;
    }
    for (const p of playPaths(play)) if (!listed.has(p)) errors.push(`${lang}: ссылка на отсутствующий файл ${p}`);
    if (!play.quest?.nodes?.[play.quest.start]) errors.push(`${lang}: нет начальной сцены`);
  }
  if (!listed.has(m.cover)) errors.push(`нет обложки ${m.cover}`);
  return errors;
}

async function exists(s3: S3Client, bucket: string, key: string): Promise<boolean> {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch {
    return false;
  }
}

async function upload(s3: S3Client, bucket: string, dir: string, prefix: string, files: GameFile[]) {
  let i = 0;
  let done = 0;
  const worker = async () => {
    while (i < files.length) {
      const f = files[i++];
      const ext = f.path.split(".").pop()?.toLowerCase() || "";
      const isData = ext === "json" || ext === "txt";
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: prefix + f.path,
          Body: await fs.readFile(inside(dir, f.path)),
          ContentType: MIME[ext] || "application/octet-stream",
          // версия в пути → медиа неизменны; данные сценария тоже, но сервер всё равно читает их сам
          CacheControl: isData ? "private, max-age=300" : "public, max-age=31536000, immutable",
        }),
      );
      if (++done % 50 === 0 || done === files.length) process.stdout.write(`  залито ${done}/${files.length}\r`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  process.stdout.write("\n");
}

async function main() {
  const { root, only, disabled, force } = args();
  const index = await readJson<IndexJson>(join(root, "index.json"));
  if (index.format !== SUPPORTED_FORMAT) throw new Error(`index.json: format ${index.format} не поддерживается`);

  const { S3_ENDPOINT, S3_ACCESS_KEY, S3_SECRET_KEY, S3_REGION } = process.env;
  const bucket = process.env.S3_BUCKET || "media";
  if (!S3_ENDPOINT || !S3_ACCESS_KEY || !S3_SECRET_KEY) throw new Error("S3 не настроен (S3_ENDPOINT/S3_ACCESS_KEY/S3_SECRET_KEY)");
  const s3 = new S3Client({
    endpoint: S3_ENDPOINT,
    region: S3_REGION || "auto",
    credentials: { accessKeyId: S3_ACCESS_KEY, secretAccessKey: S3_SECRET_KEY },
    forcePathStyle: true,
  });
  const prisma = new PrismaClient();
  let failed = 0;

  try {
    for (const entry of index.games) {
      if (only && entry.id !== only) continue;
      const dir = inside(root, entry.path.replace(/\/$/, ""));
      const m = await readJson<GameManifest & { files: GameFile[] }>(join(dir, "game.json"));
      console.log(`▶ ${m.id} ${m.version} (${m.files.length} файлов)`);
      if (m.id !== entry.id || m.version !== entry.version) {
        console.error(`  ✗ index.json и game.json расходятся (${entry.id} ${entry.version})`);
        failed++;
        continue;
      }
      const errors = await checkGame(dir, m);
      if (errors.length) {
        console.error(`  ✗ ошибок: ${errors.length}\n    ` + errors.slice(0, 30).join("\n    "));
        failed++;
        continue;
      }
      console.log("  ✓ целостность");

      const prefix = `games/${m.id}/${m.version}/`;
      if (!force && (await exists(s3, bucket, prefix + COMPLETE_MARK))) {
        console.log("  = версия уже залита");
      } else {
        await upload(s3, bucket, dir, prefix, [
          ...m.files,
          { path: "game.json", bytes: 0, sha256: "" },
        ]);
        await s3.send(new PutObjectCommand({ Bucket: bucket, Key: prefix + COMPLETE_MARK, Body: new Date().toISOString() }));
        console.log("  ✓ залито в S3");
      }

      const { files: _files, ...manifest } = m;
      const cur = await prisma.game.findUnique({ where: { id: m.id } });
      if (cur?.activeVersion === m.version) {
        await prisma.game.update({ where: { id: m.id }, data: { title: m.title, manifest: manifest as object } });
        console.log("  = версия уже активна");
      } else {
        await prisma.game.upsert({
          where: { id: m.id },
          create: { id: m.id, activeVersion: m.version, title: m.title, manifest: manifest as object, enabled: !disabled },
          update: {
            activeVersion: m.version,
            prevVersion: cur?.activeVersion ?? null,
            title: m.title,
            manifest: manifest as object,
            importedAt: new Date(),
          },
        });
        console.log(`  ✓ активная версия ${m.version}${cur ? ` (была ${cur.activeVersion})` : ""}`);
      }
    }
  } finally {
    await prisma.$disconnect();
  }
  if (failed) {
    console.error(`Готово с ошибками: ${failed} игр не установлено`);
    process.exit(1);
  }
  console.log("Готово");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
