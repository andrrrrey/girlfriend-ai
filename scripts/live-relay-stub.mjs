#!/usr/bin/env node
/**
 * Заглушка relay-kit для локальной проверки прямого эфира (/live).
 *
 *   node scripts/live-relay-stub.mjs            # порт 3100, токен "dev-relay-token"
 *   curl -X POST localhost:3100/on              # начать эфир
 *   curl -X POST localhost:3100/off             # закончить
 *   curl localhost:3100/received                # сообщения, дошедшие «до Unity»
 *
 * Видео (/live/unity.flv) — тестовая таблица, нужен ffmpeg.
 */

import { spawn } from "node:child_process";
import { createServer } from "node:http";

const PORT = Number(process.env.PORT || 3100);
const TOKEN = process.env.RELAY_INTERNAL_TOKEN || "dev-relay-token";
const STREAM_PATH = process.env.STREAM_PATH || "/live/unity";

let startedAt = null;
const received = [];
const videos = new Set();

function streamVideo(res) {
  const ffmpeg = spawn("ffmpeg", [
    "-loglevel", "error", "-re",
    "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25",
    "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=44100",
    "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-pix_fmt", "yuv420p", "-g", "25",
    "-c:a", "aac", "-f", "flv", "pipe:1",
  ]);
  videos.add(ffmpeg);
  ffmpeg.on("error", (err) => {
    console.error(`ffmpeg: ${err.message}`);
    res.destroy();
  });
  ffmpeg.on("close", () => videos.delete(ffmpeg));
  ffmpeg.stderr.pipe(process.stderr);
  res.on("close", () => ffmpeg.kill("SIGKILL"));
  res.writeHead(200, { "content-type": "video/x-flv", "access-control-allow-origin": "*" });
  ffmpeg.stdout.pipe(res);
}

createServer((req, res) => {
  const path = req.url.split("?")[0];
  const json = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  if (path.startsWith("/internal/") && req.headers["x-internal-token"] !== TOKEN) return json(401, {});
  if (path === "/internal/status") {
    return json(200, { live: !!startedAt, streams: startedAt ? [{ path: STREAM_PATH, startedAt }] : [] });
  }
  if (path === "/internal/site-chat" && req.method === "POST") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      received.push(JSON.parse(body));
      console.log("site-chat", body);
      json(202, {});
    });
    return;
  }
  if (path === "/received") return json(200, received);
  if (path === "/on" && req.method === "POST") {
    startedAt ??= new Date().toISOString();
    return json(200, { startedAt });
  }
  if (path === "/off" && req.method === "POST") {
    startedAt = null;
    for (const ffmpeg of videos) ffmpeg.kill("SIGKILL");
    return json(200, { startedAt });
  }
  if (path === `${STREAM_PATH}.flv` && startedAt) return streamVideo(res);
  return json(404, {});
}).listen(PORT, () => console.log(`relay stub: http://localhost:${PORT}, token "${TOKEN}"`));
