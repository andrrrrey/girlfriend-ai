/**
 * Подпись адресов медиа платных глав. Теги <img>/<video>/<audio> не умеют слать JWT-заголовок,
 * поэтому /games/:id/play выдаёт оплатившему игроку адреса с ?t=<срок>.<подпись>.
 */
import { createHmac, timingSafeEqual } from "crypto";

const TTL_SECONDS = 12 * 60 * 60;

function secret(): string {
  const s = process.env.GAMES_MEDIA_SECRET || process.env.JWT_SECRET;
  if (!s) throw new Error("GAMES_MEDIA_SECRET (или JWT_SECRET) не задан");
  return s;
}

function sign(gameId: string, version: string, exp: number): string {
  return createHmac("sha256", secret()).update(`games:${gameId}:${version}:${exp}`).digest("base64url");
}

export function mediaToken(gameId: string, version: string, now = Date.now()): string {
  // срок округляем до часа: одинаковые адреса в пределах часа лучше кешируются браузером
  const exp = Math.ceil((now / 1000 + TTL_SECONDS) / 3600) * 3600;
  return `${exp}.${sign(gameId, version, exp)}`;
}

export function checkMediaToken(gameId: string, version: string, token: string | undefined, now = Date.now()): boolean {
  if (!token) return false;
  const [expRaw, sig] = token.split(".");
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || !sig || exp * 1000 < now) return false;
  const want = Buffer.from(sign(gameId, version, exp));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}
