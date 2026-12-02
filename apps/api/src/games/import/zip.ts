/**
 * Распаковка zip-пакета игр без сторонних библиотек: центральный каталог + stored/deflate (zlib).
 * Пакеты студии — обычный zip до 4 ГБ, zip64 не нужен.
 *
 * Безопасность (пакет загружает админ, но архив всё равно чужой): пути только внутри папки назначения,
 * распакованный размер каждого файла сверяется с заголовком (защита от zip-бомб), общий лимит размера и числа файлов.
 */
import { promises as fs } from "fs";
import { dirname, posix, resolve, sep } from "path";
import { inflateRawSync } from "zlib";

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;
const MAX_ENTRIES = 20000;
const MAX_TOTAL = 4 * 1024 * 1024 * 1024 - 1;

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  offset: number;
}

export interface ZipLimits {
  maxTotalBytes?: number;
}

async function readAt(fh: fs.FileHandle, pos: number, len: number): Promise<Buffer> {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, pos);
  if (bytesRead !== len) throw new Error("zip: файл оборван");
  return buf;
}

/** Список файлов архива из центрального каталога. */
export async function listZip(fh: fs.FileHandle): Promise<ZipEntry[]> {
  const { size } = await fh.stat();
  if (size < 22) throw new Error("zip: это не zip-архив");
  const tailLen = Math.min(size, 22 + 0xffff);
  const tail = await readAt(fh, size - tailLen, tailLen);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("zip: это не zip-архив (нет каталога)");
  const count = tail.readUInt16LE(eocd + 10);
  const cenSize = tail.readUInt32LE(eocd + 12);
  const cenOffset = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || cenSize === 0xffffffff || cenOffset === 0xffffffff) {
    throw new Error("zip: архивы zip64 не поддерживаются");
  }
  if (count > MAX_ENTRIES) throw new Error(`zip: слишком много файлов (${count})`);
  if (cenOffset + cenSize > size) throw new Error("zip: каталог за концом файла");

  const cen = await readAt(fh, cenOffset, cenSize);
  const out: ZipEntry[] = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cen.length || cen.readUInt32LE(p) !== CEN_SIG) throw new Error("zip: повреждён каталог");
    const flags = cen.readUInt16LE(p + 8);
    const method = cen.readUInt16LE(p + 10);
    const compressedSize = cen.readUInt32LE(p + 20);
    const entrySize = cen.readUInt32LE(p + 24);
    const nameLen = cen.readUInt16LE(p + 28);
    const extraLen = cen.readUInt16LE(p + 30);
    const commentLen = cen.readUInt16LE(p + 32);
    const offset = cen.readUInt32LE(p + 42);
    const raw = cen.subarray(p + 46, p + 46 + nameLen);
    // бит 11 — имя в UTF-8; иначе кодировка неизвестна (cp437/cp866) — нужные нам пути пакета латинские
    const name = raw.toString(flags & 0x800 ? "utf8" : "latin1");
    if (flags & 0x1) throw new Error(`zip: зашифрованный файл ${name}`);
    if (compressedSize === 0xffffffff || entrySize === 0xffffffff || offset === 0xffffffff) {
      throw new Error("zip: архивы zip64 не поддерживаются");
    }
    out.push({ name, method, compressedSize, size: entrySize, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** Содержимое одного файла архива. */
export async function readEntry(fh: fs.FileHandle, e: ZipEntry): Promise<Buffer> {
  const loc = await readAt(fh, e.offset, 30);
  if (loc.readUInt32LE(0) !== LOC_SIG) throw new Error(`zip: повреждён заголовок ${e.name}`);
  const start = e.offset + 30 + loc.readUInt16LE(26) + loc.readUInt16LE(28);
  const data = e.compressedSize ? await readAt(fh, start, e.compressedSize) : Buffer.alloc(0);
  let out: Buffer;
  if (e.method === 0) out = data;
  else if (e.method === 8) out = e.size ? inflateRawSync(data, { maxOutputLength: e.size }) : Buffer.alloc(0);
  else throw new Error(`zip: метод сжатия ${e.method} не поддерживается (${e.name})`);
  if (out.length !== e.size) throw new Error(`zip: размер не совпал (${e.name})`);
  return out;
}

/** Безопасный относительный путь внутри архива или null (каталог, абсолютный путь, «..»). */
export function safeName(name: string): string | null {
  const n = name.replace(/\\/g, "/");
  if (!n || n.endsWith("/") || n.startsWith("/") || /^[a-zA-Z]:/.test(n)) return null;
  const norm = posix.normalize(n);
  if (norm.startsWith("../") || norm === ".." || norm.includes("/../")) return null;
  return norm;
}

/**
 * Распаковывает пакет игр в dest. Корень пакета — папка с index.json (в архиве он может лежать
 * во вложенной папке). Берутся только index.json и games/** — инструкции и скрипты студии не нужны.
 * Возвращает путь к корню пакета (= dest).
 */
export async function extractGamesPackage(zipPath: string, dest: string, limits: ZipLimits = {}): Promise<string> {
  const fh = await fs.open(zipPath, "r");
  try {
    const entries = await listZip(fh);
    const index = entries
      .map((e) => ({ e, n: safeName(e.name) }))
      .filter((x) => x.n && posix.basename(x.n) === "index.json")
      .sort((a, b) => a.n!.split("/").length - b.n!.split("/").length)[0];
    if (!index) throw new Error("в архиве нет index.json — это не пакет игр студии");
    const prefix = posix.dirname(index.n!) === "." ? "" : posix.dirname(index.n!) + "/";

    const wanted = entries
      .map((e) => ({ e, n: safeName(e.name) }))
      .filter((x) => x.n && x.n.startsWith(prefix))
      .map((x) => ({ e: x.e, rel: x.n!.slice(prefix.length) }))
      .filter((x) => x.rel === "index.json" || x.rel.startsWith("games/"));

    const maxTotal = Math.min(limits.maxTotalBytes ?? MAX_TOTAL, MAX_TOTAL);
    const total = wanted.reduce((s, x) => s + x.e.size, 0);
    if (total > maxTotal) throw new Error(`пакет слишком большой после распаковки (${Math.round(total / 1048576)} МБ)`);

    const root = resolve(dest);
    for (const { e, rel } of wanted) {
      const target = resolve(root, rel);
      if (!target.startsWith(root + sep)) throw new Error(`путь вне папки: ${e.name}`);
      await fs.mkdir(dirname(target), { recursive: true });
      await fs.writeFile(target, await readEntry(fh, e));
    }
    return root;
  } finally {
    await fh.close();
  }
}
