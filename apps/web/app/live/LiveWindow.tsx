"use client";

import React, { useCallback, useState } from "react";
import { useAuth } from "../../context/auth";
import { useT } from "../../context/language";
import type { LiveCurrent, LiveHistory } from "../../lib/live";
import LiveChat from "./LiveChat";
import LivePlayer from "./LivePlayer";
import { useLiveSocket } from "./useLiveSocket";
import css from "./live.module.css";

interface Props {
  initial: LiveCurrent | null;
  initialHistory: LiveHistory | null;
  wsUrl: string | null;
}

export default function LiveWindow({ initial, ...rest }: Props) {
  const { t } = useT();
  if (initial?.enabled === false) {
    return (
      <main className={css.disabled}>
        <h1>{t("live.offlineTitle")}</h1>
        <p>{t("live.offlineHint")}</p>
      </main>
    );
  }
  return <LiveRoom initial={initial} {...rest} />;
}

function LiveRoom({ initial, initialHistory, wsUrl }: Props) {
  const { t } = useT();
  const { user: profile, loading } = useAuth();
  const user = profile ?? (loading ? undefined : null);
  const [draft, setDraft] = useState("");
  // Не затираем то, что пользователь уже успел набрать следом.
  const restoreDraft = useCallback((content: string) => setDraft((d) => d || content), []);
  const room = useLiveSocket({
    wsUrl,
    initial,
    initialHistory,
    userId: user === undefined ? undefined : (user?.id ?? null),
    onRejected: restoreDraft,
  });
  const { current, feed } = room;
  const live = current?.live ?? false;

  return (
    <main className={css.room}>
      <div className={css.videoColumn}>
        <LivePlayer live={live} playback={current?.playback ?? null} />
        <h1 className={css.title}>
          {current?.character ? `${current.character.name} — ${t("live.title")}` : t("live.title")}
        </h1>
      </div>
      <LiveChat
        live={live}
        maxChars={current?.chatLimits.maxChars ?? 300}
        user={user}
        messages={feed.messages}
        hasOlder={feed.hasOlder}
        pending={room.pending}
        loadingOlder={room.loadingOlder}
        error={room.error}
        canWrite={room.canWrite}
        draft={draft}
        onDraft={setDraft}
        onSend={room.send}
        onLoadOlder={room.loadOlder}
        onClearError={room.clearError}
      />
    </main>
  );
}
