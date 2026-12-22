/**
 * Запуск живого потока в <video>: HTTP-FLV через mpegts.js (минимальная задержка),
 * а где его нет (iPhone, Safari без MSE) — встроенный в браузер HLS.
 */

import type { LivePlayback } from "../../lib/live";

export interface PlaybackEvents {
  onPlaying: () => void;
  /** Поток оборвался или не открылся — стоит попробовать ещё раз. */
  onFailed: () => void;
  onUnsupported: () => void;
  /** Браузер запретил автозапуск — нужен клик пользователя. */
  onBlocked: () => void;
}

/** @returns функция остановки; после неё события не приходят */
export function startPlayback(video: HTMLVideoElement, playback: LivePlayback, events: PlaybackEvents): () => void {
  let stopped = false;
  let cleanup = () => {};
  const emit = (fn: () => void) => {
    if (!stopped) fn();
  };
  const play = () => {
    video.play().catch((err: DOMException) => {
      if (err.name === "NotAllowedError") emit(events.onBlocked);
    });
  };
  const onPlaying = () => emit(events.onPlaying);
  video.addEventListener("playing", onPlaying);

  const startHls = () => {
    if (!playback.hlsUrl || !video.canPlayType("application/vnd.apple.mpegurl")) {
      emit(events.onUnsupported);
      return;
    }
    const onFailed = () => emit(events.onFailed);
    video.addEventListener("error", onFailed);
    video.addEventListener("ended", onFailed);
    cleanup = () => {
      video.removeEventListener("error", onFailed);
      video.removeEventListener("ended", onFailed);
      video.removeAttribute("src");
      video.load();
    };
    video.src = playback.hlsUrl;
    play();
  };

  const start = async () => {
    // Пакет трогает window при загрузке — только динамический импорт.
    const mpegts = "MediaSource" in window ? (await import("mpegts.js")).default : null;
    if (stopped) return;
    if (!mpegts?.isSupported()) return startHls();

    const player = mpegts.createPlayer(
      { type: "flv", isLive: true, url: playback.flvUrl },
      {
        enableStashBuffer: false,
        liveBufferLatencyChasing: true,
        liveBufferLatencyMaxLatency: 1.5,
        liveBufferLatencyMinRemain: 0.3,
      },
    );
    cleanup = () => player.destroy();
    player.on(mpegts.Events.ERROR, () => emit(events.onFailed));
    player.on(mpegts.Events.LOADING_COMPLETE, () => emit(events.onFailed));
    player.attachMediaElement(video);
    player.load();
    play();
  };
  start().catch(() => emit(events.onFailed));

  return () => {
    stopped = true;
    video.removeEventListener("playing", onPlaying);
    cleanup();
  };
}
