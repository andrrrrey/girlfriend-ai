/**
 * Установка и обновление игр из распакованного пакета студии квестов (ИНСТРУКЦИЯ.md пакета, п. 4.8).
 * Общая часть для CLI (import-games.ts) и загрузки zip в админке (games-upload.service.ts).
 *
 * Для каждой игры из index.json:
 *   1. проверка целостности: каждый файл из game.json есть, размер и sha256 совпадают; все пути play.<lang>.json
 *      ведут на файлы пакета (то же, что check_package.py);
 *   2. заливка в S3 под games/<id>/<version>/… (уже залитая версия пропускается — версия = отпечаток содержимого);
 *   3. переключение активной версии в таблице games; прежняя версия остаётся доступной (prevVersion).
 * Код сайта менять не нужно, пока format в game.json равен 1.
 */
import { createHash } from "crypto";
import { promises as fs } from "fs";
import { join, resolve, sep } from "path";
import type { PrismaClient } from "@prisma/client";
import type { GameFile, GameManifest, PlayData } from "../game-types";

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

/** Куда заливать файлы: S3 через S3Service на сервере или свой S3Client в CLI. */
export interface GameStore {
  exists(key: string): Promise<boolean>;
  put(key: string, body: Buffer, contentType: string, cacheControl: string): Promise<void>;
}

export interface ImportOptions {
  only?: string;
  /** новую игру не показывать на витрине до включения в админке */
  disabled?: boolean;
  /** перезалить уже залитую версию */
  force?: boolean;
  log?: (line: string) => void;
  progress?: (stage: "check" | "upload", done: number, total: number) => void;
}

export interface ImportResult {
  installed: { id: string; version: string; status: "new" | "updated" | "same" }[];
  failed: { id: string; errors: string[] }[];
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

async function checkGame(
  dir: string,
  m: GameManifest & { files: GameFile[] },
  progress?: ImportOptions["progress"],
): Promise<string[]> {
  const errors: string[] = [];
  if (m.format !== SUPPORTED_FORMAT) errors.push(`format ${m.format} не поддерживается (нужен ${SUPPORTED_FORMAT})`);
  if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(m.id)) errors.push(`недопустимый id: ${m.id}`);
  if (!/^v[a-z0-9]{4,40}$/.test(m.version)) errors.push(`недопустимая версия: ${m.version}`);
  if (errors.length) return errors;
  const listed = new Set(m.files.map((f) => f.path));
  let done = 0;
  for (const f of m.files) {
    const p = inside(dir, f.path);
    const st = await fs.stat(p).catch(() => null);
    if (!st?.isFile()) errors.push(`нет файла ${f.path}`);
    else if (st.size !== f.bytes || (await sha256(p)) !== f.sha256) errors.push(`файл изменён или повреждён: ${f.path}`);
    if (++done % 50 === 0 || done === m.files.length) progress?.("check", done, m.files.length);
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

async function upload(store: GameStore, dir: string, prefix: string, files: GameFile[], progress?: ImportOptions["progress"]) {
  let i = 0;
  let done = 0;
  const worker = async () => {
    while (i < files.length) {
      const f = files[i++];
      const ext = f.path.split(".").pop()?.toLowerCase() || "";
      const isData = ext === "json" || ext === "txt";
      // версия в пути → медиа неизменны; данные сценария тоже, но сервер всё равно читает их сам
      await store.put(
        prefix + f.path,
        await fs.readFile(inside(dir, f.path)),
        MIME[ext] || "application/octet-stream",
        isData ? "private, max-age=300" : "public, max-age=31536000, immutable",
      );
      if (++done % 25 === 0 || done === files.length) progress?.("upload", done, files.length);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
}

/** Устанавливает игры из распакованного пакета root. Ошибка одной игры не мешает остальным. */
export async function importPackage(
  rootDir: string,
  deps: { store: GameStore; prisma: PrismaClient },
  opts: ImportOptions = {},
): Promise<ImportResult> {
  const { store, prisma } = deps;
  const log = opts.log || (() => undefined);
  const root = resolve(rootDir);
  const index = await readJson<IndexJson>(join(root, "index.json")).catch(() => {
    throw new Error("нет или не читается index.json — это не пакет игр студии");
  });
  if (index.format !== SUPPORTED_FORMAT) throw new Error(`index.json: format ${index.format} не поддерживается`);
  if (!Array.isArray(index.games) || !index.games.length) throw new Error("index.json: в пакете нет игр");

  const result: ImportResult = { installed: [], failed: [] };
  for (const entry of index.games) {
    if (opts.only && entry.id !== opts.only) continue;
    const fail = (errors: string[]) => {
      result.failed.push({ id: entry.id, errors });
      log(`  ✗ ${entry.id}: ошибок ${errors.length}\n    ` + errors.slice(0, 30).join("\n    "));
    };
    try {
      const dir = inside(root, String(entry.path || "").replace(/\/$/, ""));
      const m = await readJson<GameManifest & { files: GameFile[] }>(join(dir, "game.json"));
      log(`▶ ${m.id} ${m.version} (${m.files.length} файлов)`);
      if (m.id !== entry.id || m.version !== entry.version) {
        fail([`index.json и game.json расходятся (${entry.id} ${entry.version})`]);
        continue;
      }
      const errors = await checkGame(dir, m, opts.progress);
      if (errors.length) {
        fail(errors);
        continue;
      }
      log("  ✓ целостность");

      const prefix = `games/${m.id}/${m.version}/`;
      if (!opts.force && (await store.exists(prefix + COMPLETE_MARK))) {
        log("  = версия уже залита");
      } else {
        await upload(store, dir, prefix, [...m.files, { path: "game.json", bytes: 0, sha256: "" }], opts.progress);
        await store.put(prefix + COMPLETE_MARK, Buffer.from(new Date().toISOString()), "text/plain", "no-store");
        log("  ✓ залито в S3");
      }

      const { files: _files, ...manifest } = m;
      const cur = await prisma.game.findUnique({ where: { id: m.id } });
      if (cur?.activeVersion === m.version) {
        await prisma.game.update({ where: { id: m.id }, data: { title: m.title, manifest: manifest as object } });
        log("  = версия уже активна");
        result.installed.push({ id: m.id, version: m.version, status: "same" });
      } else {
        await prisma.game.upsert({
          where: { id: m.id },
          create: { id: m.id, activeVersion: m.version, title: m.title, manifest: manifest as object, enabled: !opts.disabled },
          update: {
            activeVersion: m.version,
            prevVersion: cur?.activeVersion ?? null,
            title: m.title,
            manifest: manifest as object,
            importedAt: new Date(),
          },
        });
        log(`  ✓ активная версия ${m.version}${cur ? ` (была ${cur.activeVersion})` : ""}`);
        result.installed.push({ id: m.id, version: m.version, status: cur ? "updated" : "new" });
      }
    } catch (e) {
      fail([e instanceof Error ? e.message : String(e)]);
    }
  }
  if (opts.only && !result.installed.length && !result.failed.length) {
    throw new Error(`игры ${opts.only} нет в пакете`);
  }
  return result;
}
