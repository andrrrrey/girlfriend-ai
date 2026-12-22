"use client";

import Link from "next/link";
import React, { useLayoutEffect, useRef, useState } from "react";
import { useT } from "../../context/language";
import type { TKey } from "../../lib/i18n";
import type { LiveErrorCode, LiveMessage } from "../../lib/live";
import { rememberReturnTo } from "../../lib/returnTo";
import type { LiveChatError, PendingMessage } from "./useLiveSocket";
import css from "./live.module.css";

/** Ближе этого к низу — лента сама прокручивается к новым сообщениям. */
const STICK_TO_BOTTOM_PX = 40;

const ERROR_KEYS: Record<LiveErrorCode, TKey> = {
  BAD_REQUEST: "live.error.BAD_REQUEST",
  TOO_LONG: "live.error.TOO_LONG",
  RATE_LIMIT: "live.error.RATE_LIMIT",
  OFFLINE: "live.offlineTitle",
  UNAUTHORIZED: "live.error.UNAUTHORIZED",
  FORBIDDEN: "live.error.FORBIDDEN",
  INTERNAL: "live.error.INTERNAL",
};

interface Props {
  live: boolean;
  maxChars: number;
  /** undefined — ещё проверяем вход; null — гость. */
  user: { id: string; nickname: string | null } | null | undefined;
  messages: LiveMessage[];
  pending: PendingMessage[];
  hasOlder: boolean;
  loadingOlder: boolean;
  error: LiveChatError | null;
  canWrite: boolean;
  draft: string;
  onDraft: (value: string) => void;
  onSend: (content: string) => boolean;
  onLoadOlder: () => void;
  onClearError: () => void;
}

export default function LiveChat(props: Props) {
  const { t } = useT();
  const { live, maxChars, user, messages, pending, error, draft } = props;
  const listRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const before = useRef<{ firstSeq?: number; height: number }>({ height: 0 });
  const [unseen, setUnseen] = useState(false);

  // Старые сообщения добавились сверху — удерживаем место чтения; новые снизу —
  // прокручиваем, только если пользователь и так был внизу.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const firstSeq = messages[0]?.seq;
    const { firstSeq: prevFirst, height } = before.current;
    if (firstSeq !== undefined && prevFirst !== undefined && firstSeq < prevFirst) {
      list.scrollTop += list.scrollHeight - height;
    } else if (stick.current) {
      list.scrollTop = list.scrollHeight;
    } else {
      setUnseen(true);
    }
    before.current = { firstSeq, height: list.scrollHeight };
  }, [messages, pending]);

  const onScroll = () => {
    const list = listRef.current;
    if (!list) return;
    stick.current = list.scrollHeight - list.scrollTop - list.clientHeight < STICK_TO_BOTTOM_PX;
    if (stick.current) setUnseen(false);
  };
  const scrollToBottom = () => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  };

  const content = draft.trim();
  const canSend = props.canWrite && live && content.length > 0 && content.length <= maxChars;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSend || !props.onSend(content)) return;
    stick.current = true;
    props.onDraft("");
  };

  return (
    <section className={css.chat} aria-label={t("live.chatTitle")}>
      <div className={css.feedWrap}>
        <div className={css.feed} ref={listRef} onScroll={onScroll} role="log">
          {props.hasOlder && (
            <button className={css.older} onClick={props.onLoadOlder} disabled={props.loadingOlder}>
              {t("live.loadOlder")}
            </button>
          )}
          {messages.length === 0 && pending.length === 0 && <p className={css.empty}>{t("live.empty")}</p>}
          {messages.map((m) => (
            <div key={m.id} className={`${css.message}${m.userId === user?.id ? ` ${css.own}` : ""}`}>
              <span className={css.author}>{m.username}</span> {m.content}
            </div>
          ))}
          {pending.map((m) => (
            <div key={m.clientMsgId} className={`${css.message} ${css.own} ${css.pending}`}>
              {user?.nickname && <span className={css.author}>{user.nickname}</span>} {m.content}
              {m.failed && <span className={css.failed}> · {t("live.notSent")}</span>}
            </div>
          ))}
        </div>
        {unseen && <button className={css.unseen} onClick={scrollToBottom}>{t("live.newMessages")}</button>}
      </div>

      {error && (
        <div className={css.error} role="alert">
          <span>
            {t(ERROR_KEYS[error.code], { max: maxChars, seconds: Math.ceil((error.retryAfterMs ?? 1000) / 1000) })}
          </span>
          <button onClick={props.onClearError} aria-label={t("common.close")}>×</button>
        </div>
      )}

      {user === null && (
        <div className={css.signIn}>
          <span>{t("live.signInToWrite")}</span>
          <div>
            <Link href="/login" className={css.send} onClick={() => rememberReturnTo()}>{t("auth.signInBtn")}</Link>
            <Link href="/register" className={css.register} onClick={() => rememberReturnTo()}>
              {t("auth.createAccountBtn")}
            </Link>
          </div>
        </div>
      )}
      {user && (
        <form className={css.composer} onSubmit={submit}>
          <input
            value={draft}
            onChange={(e) => props.onDraft(e.target.value)}
            placeholder={live ? t("live.placeholder") : t("live.offlineTitle")}
            aria-label={t("live.placeholder")}
            disabled={!live}
            autoComplete="off"
          />
          <button className={css.send} disabled={!canSend}>{t("live.send")}</button>
          {draft.length > maxChars - 50 && (
            <span className={content.length > maxChars ? css.counterOver : css.counter}>
              {content.length}/{maxChars}
            </span>
          )}
        </form>
      )}
    </section>
  );
}
