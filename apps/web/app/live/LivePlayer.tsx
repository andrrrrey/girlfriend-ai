"use client";

import React, { useEffect, useRef, useState } from "react";
import { useT } from "../../context/language";
import type { LivePlayback } from "../../lib/live";
import { startPlayback } from "./playback";
import css from "./live.module.css";

/** Паузы между автоповторами; дальше — кнопка «Повторить». */
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

type PlayerState = "connecting" | "playing" | "blocked" | "unsupported" | "failed";

/** iPhone не умеет Fullscreen API для обычных элементов — только своё для <video>. */
interface WebkitVideo extends HTMLVideoElement {
  webkitEnterFullscreen?: () => void;
}

export default function LivePlayer({ live, playback }: { live: boolean; playback: LivePlayback | null }) {
  const { t } = useT();
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<WebkitVideo>(null);
  const attempts = useRef(0);
  const [state, setState] = useState<PlayerState>("connecting");
  const [run, setRun] = useState(0);
  const [muted, setMuted] = useState(true);
  const flvUrl = playback?.flvUrl;
  const hlsUrl = playback?.hlsUrl;
  const online = live && !!flvUrl;

  // Зависимости — строки адресов: каждый реконнект чата приносит новый объект playback,
  // а перезапускать из-за него видео нельзя.
  useEffect(() => {
    const video = videoRef.current;
    if (!online || !video) {
      attempts.current = 0;
      return;
    }
    let retry: ReturnType<typeof setTimeout> | undefined;
    setState("connecting");
    const stop = startPlayback(video, { flvUrl, hlsUrl }, {
      onPlaying: () => {
        attempts.current = 0;
        setState("playing");
      },
      onBlocked: () => setState("blocked"),
      onUnsupported: () => setState("unsupported"),
      onFailed: () => {
        if (retry) return;
        const delay = RETRY_DELAYS_MS[attempts.current];
        if (delay === undefined) return setState("failed");
        attempts.current += 1;
        setState("connecting");
        retry = setTimeout(() => setRun((n) => n + 1), delay);
      },
    });
    return () => {
      clearTimeout(retry);
      stop();
    };
  }, [online, flvUrl, hlsUrl, run]);

  const unblock = () => {
    videoRef.current?.play().catch(() => undefined);
  };
  const retryNow = () => {
    attempts.current = 0;
    setRun((n) => n + 1);
  };
  const toggleFullscreen = () => {
    const stage = stageRef.current;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else if (stage?.requestFullscreen) void stage.requestFullscreen().catch(() => undefined);
    else videoRef.current?.webkitEnterFullscreen?.();
  };

  if (!online) {
    return (
      <div className={css.stage}>
        <div className={css.notice} role="status">
          <strong>{t("live.offlineTitle")}</strong>
          <span>{t("live.offlineHint")}</span>
        </div>
      </div>
    );
  }

  return (
    <div className={css.stage} ref={stageRef}>
      <video ref={videoRef} className={css.video} muted={muted} playsInline aria-label={t("live.title")} />
      <span className={css.badge}><i className={css.dot} />LIVE</span>

      {state !== "playing" && (
        <div className={css.notice} role="status">
          {state === "connecting" && <span>{t("live.connecting")}</span>}
          {state === "unsupported" && <span>{t("live.unsupported")}</span>}
          {state === "blocked" && <button className={css.control} onClick={unblock}>{t("live.play")}</button>}
          {state === "failed" && (
            <>
              <span>{t("live.failed")}</span>
              <button className={css.control} onClick={retryNow}>{t("common.retry")}</button>
            </>
          )}
        </div>
      )}

      {state === "playing" && (
        <div className={css.controls}>
          <button className={css.control} onClick={() => setMuted((m) => !m)}>
            {muted ? t("live.unmute") : t("live.mute")}
          </button>
          <button className={css.control} onClick={toggleFullscreen}>{t("live.fullscreen")}</button>
        </div>
      )}
    </div>
  );
}
