/**
 * Установка игр загрузкой zip-пакета студии в админке (без доступа к серверу).
 *
 * Браузер шлёт zip кусками по CHUNK_SIZE < 1 МБ (лимит тела запроса у прокси перед сайтом), каждый кусок —
 * отдельный объект в S3. Поэтому неважно, на какой экземпляр api попал запрос: всё состояние — в S3
 * (games-uploads/<uploadId>/part-…, status.json). По команде «готово» один экземпляр собирает zip во
 * временную папку, распаковывает, проверяет и заливает игры (import/package-import.ts), пишет ход в status.json;
 * админка его опрашивает. Куски и временные файлы удаляются после установки.
 */
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { Readable } from "stream";
import { PrismaService } from "../../prisma.service";
import { S3Service } from "../../s3/s3.service";
import { importPackage, type ImportResult } from "./package-import";
import { extractGamesPackage } from "./zip";

// Перед сайтом стоит обратный прокси (Angie/nginx) с лимитом тела запроса по умолчанию 1 МБ — кусок меньше него.
export const CHUNK_SIZE = 900 * 1024;
const MAX_ZIP = 2 * 1024 * 1024 * 1024;
const MAX_LOG = 300;
const PREFIX = "games-uploads/";
const UPLOAD_ID = /^[0-9a-f-]{36}$/;

export type UploadState = "uploading" | "queued" | "unpacking" | "checking" | "uploading_s3" | "done" | "error";

export interface UploadStatus {
  id: string;
  name: string;
  size: number;
  parts: number;
  state: UploadState;
  /** ход текущего шага: проверено / залито файлов */
  done: number;
  total: number;
  log: string[];
  result?: ImportResult;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

@Injectable()
export class GamesUploadService {
  private readonly logger = new Logger(GamesUploadService.name);
  private busy = false;

  constructor(
    private readonly s3: S3Service,
    private readonly prisma: PrismaService,
  ) {}

  private key(id: string, name: string) {
    return `${PREFIX}${id}/${name}`;
  }

  private partKey(id: string, n: number) {
    return this.key(id, `part-${String(n).padStart(6, "0")}`);
  }

  private checkId(id: string) {
    if (!UPLOAD_ID.test(id)) throw new NotFoundException();
  }

  private async save(st: UploadStatus) {
    st.updatedAt = new Date().toISOString();
    if (st.log.length > MAX_LOG) st.log = [...st.log.slice(0, 20), "…", ...st.log.slice(-(MAX_LOG - 21))];
    await this.s3.putObject(this.key(st.id, "status.json"), Buffer.from(JSON.stringify(st)), "application/json", "no-store");
  }

  async status(id: string): Promise<UploadStatus> {
    this.checkId(id);
    try {
      return JSON.parse((await this.s3.getObjectBuffer(this.key(id, "status.json"))).toString("utf-8")) as UploadStatus;
    } catch {
      throw new NotFoundException({ error: "GAME_UPLOAD_NOT_FOUND" });
    }
  }

  /** Начать загрузку: размер zip → id и размер куска. */
  async start(body: { size?: unknown; name?: unknown }) {
    if (!this.s3.isConfigured()) throw new ServiceUnavailableException("S3 is not configured");
    const size = Number(body.size);
    if (!Number.isInteger(size) || size < 22) throw new BadRequestException("Пустой файл");
    if (size > MAX_ZIP) throw new BadRequestException("Пакет больше 2 ГБ");
    const name = String(body.name || "package.zip").slice(0, 200);
    if (!/\.zip$/i.test(name)) throw new BadRequestException("Нужен zip-архив пакета студии");
    const now = new Date().toISOString();
    const st: UploadStatus = {
      id: randomUUID(), name, size, parts: Math.ceil(size / CHUNK_SIZE), state: "uploading",
      done: 0, total: 0, log: [], createdAt: now, updatedAt: now,
    };
    await this.save(st);
    return { uploadId: st.id, chunkSize: CHUNK_SIZE, parts: st.parts };
  }

  /** Один кусок zip (тело запроса — байты как есть). Повтор того же куска перезаписывает его. */
  async chunk(id: string, index: number, req: Readable & { headers: Record<string, unknown> }) {
    this.checkId(id);
    if (!Number.isInteger(index) || index < 0 || index >= Math.ceil(MAX_ZIP / CHUNK_SIZE)) throw new BadRequestException("Неверный номер куска");
    const len = Number(req.headers["content-length"]);
    if (Number.isFinite(len) && len > CHUNK_SIZE) throw new BadRequestException("Кусок больше допустимого");
    const parts: Buffer[] = [];
    let total = 0;
    for await (const c of req) {
      total += (c as Buffer).length;
      if (total > CHUNK_SIZE) throw new BadRequestException("Кусок больше допустимого");
      parts.push(c as Buffer);
    }
    if (!total) throw new BadRequestException("Пустой кусок");
    await this.s3.putObject(this.partKey(id, index), Buffer.concat(parts), "application/octet-stream", "no-store");
    return { ok: true, index, bytes: total };
  }

  /** Все куски на месте — проверить и установить игры (в фоне; ход — в status). */
  async finish(id: string, opts: { disabled?: unknown; force?: unknown }) {
    const st = await this.status(id);
    if (st.state !== "uploading") throw new ConflictException("Установка уже идёт или закончена — загрузите пакет заново");
    if (this.busy) throw new ConflictException("Сейчас уже устанавливается другой пакет — подождите");
    for (let n = 0; n < st.parts; n++) {
      if (!(await this.s3.exists(this.partKey(id, n)))) throw new BadRequestException(`Не загружен кусок ${n + 1} из ${st.parts}`);
    }
    st.state = "queued";
    await this.save(st);
    this.busy = true;
    void this.run(st, { disabled: opts.disabled === true, force: opts.force === true }).finally(() => {
      this.busy = false;
    });
    return st;
  }

  private async run(st: UploadStatus, opts: { disabled: boolean; force: boolean }) {
    const tmp = await fs.mkdtemp(join(tmpdir(), "games-upload-"));
    let lastSave = 0;
    const saveSoon = async (force = false) => {
      if (!force && Date.now() - lastSave < 1500) return;
      lastSave = Date.now();
      await this.save(st).catch((e) => this.logger.warn(`games upload ${st.id}: status not saved: ${String(e)}`));
    };
    const step = async (state: UploadState, line: string) => {
      st.state = state;
      st.done = 0;
      st.total = 0;
      st.log.push(line);
      await saveSoon(true);
    };
    try {
      await step("unpacking", `Сборка архива ${st.name} (${Math.round(st.size / 1048576)} МБ)…`);
      const zip = join(tmp, "package.zip");
      for (let n = 0; n < st.parts; n++) await fs.appendFile(zip, await this.s3.getObjectBuffer(this.partKey(st.id, n)));
      const { size } = await fs.stat(zip);
      if (size !== st.size) throw new Error(`архив собран не полностью: ${size} из ${st.size} байт — загрузите заново`);

      st.log.push("Распаковка…");
      await saveSoon(true);
      const root = await extractGamesPackage(zip, join(tmp, "package"));
      await fs.rm(zip, { force: true });

      await step("checking", "Проверка и установка игр…");
      const result = await importPackage(
        root,
        { store: { exists: (k) => this.s3.exists(k), put: (k, b, ct, cc) => this.s3.putObject(k, b, ct, cc) }, prisma: this.prisma },
        {
          ...opts,
          log: (l) => {
            st.log.push(l);
            void saveSoon();
          },
          progress: (stage, done, total) => {
            st.state = stage === "check" ? "checking" : "uploading_s3";
            st.done = done;
            st.total = total;
            void saveSoon();
          },
        },
      );
      st.result = result;
      st.state = result.installed.length ? "done" : "error";
      if (!result.installed.length) st.error = "Ни одна игра не установлена — см. журнал";
      st.log.push(
        result.failed.length
          ? `Готово с ошибками: установлено ${result.installed.length}, не установлено ${result.failed.length}`
          : `Готово: установлено игр — ${result.installed.length}`,
      );
      this.logger.log(`games upload ${st.id}: installed ${result.installed.map((g) => `${g.id}@${g.version}`).join(", ") || "—"}`);
    } catch (e) {
      st.state = "error";
      st.error = e instanceof Error ? e.message : String(e);
      st.log.push("✗ " + st.error);
      this.logger.warn(`games upload ${st.id}: ${st.error}`);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
      // куски больше не нужны: при ошибке zip всё равно загружают заново
      for (let n = 0; n < st.parts; n++) await this.s3.deleteObject(this.partKey(st.id, n)).catch(() => undefined);
      await saveSoon(true);
    }
  }
}
