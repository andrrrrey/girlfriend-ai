"use client";

/**
 * Соединение страницы эфира: статус, лента чата и отправка сообщений.
 *
 * Гость подключается только на чтение. Вошедший пользователь после открытия
 * сокета шлёт свой access-токен отдельным кадром (не в URL — чтобы не попал в логи).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { getAccessToken } from "../../lib/api";
import {
  getLiveHistory,
  type LiveCurrent,
  type LiveErrorCode,
  type LiveFrame,
  type LiveHistory,
  type LiveMessage,
} from "../../lib/live";

/** Столько сообщений держим на странице; более старые можно догрузить кнопкой. */
const FEED_CAP = 200;
const ACK_TIMEOUT_MS = 10_000;
const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 30_000;

export interface PendingMessage {
  clientMsgId: string;
  content: string;
  failed: boolean;
}

export interface LiveChatError {
  code: LiveErrorCode;
  retryAfterMs?: number;
}

interface Feed {
  sessionId: string | null;
  messages: LiveMessage[];
  hasOlder: boolean;
}

function mergeMessages(...lists: LiveMessage[][]): LiveMessage[] {
  const byId = new Map(lists.flat().map((m) => [m.id, m]));
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

function toFeed(history: LiveHistory | null): Feed {
  return {
    sessionId: history?.sessionId ?? null,
    messages: history?.messages ?? [],
    hasOlder: history?.nextCursor != null,
  };
}

function append(feed: Feed, incoming: LiveMessage[]): Feed {
  const merged = mergeMessages(feed.messages, incoming);
  // Догруженную вручную историю не выбрасываем при каждом новом сообщении.
  const messages = merged.slice(-Math.max(FEED_CAP, feed.messages.length));
  return { ...feed, messages, hasOlder: feed.hasOlder || messages.length < merged.length };
}

/** Адрес по умолчанию: локально — порт API, в проде — тот же домен (маршрут /live/ws ведёт в API). */
function defaultWsUrl(): string {
  const { protocol, hostname, host } = window.location;
  if (hostname === "localhost" || hostname === "127.0.0.1") return `ws://${hostname}:8080/live/ws`;
  return `${protocol === "https:" ? "wss" : "ws"}://${host}/live/ws`;
}

export function useLiveSocket(opts: {
  wsUrl: string | null;
  initial: LiveCurrent | null;
  initialHistory: LiveHistory | null;
  /** undefined — ещё не знаем, вошёл ли пользователь; null — гость. */
  userId: string | null | undefined;
  /** Сервер не принял сообщение — вернуть текст в поле ввода. */
  onRejected: (content: string) => void;
}) {
  const { wsUrl, userId } = opts;
  const [current, setCurrent] = useState(opts.initial);
  const [feed, setFeed] = useState<Feed>(() => toFeed(opts.initialHistory));
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const [error, setError] = useState<LiveChatError | null>(null);
  const [canWrite, setCanWrite] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const socketRef = useRef<WebSocket | null>(null);
  const ackTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const feedRef = useRef(feed);
  feedRef.current = feed;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const onRejectedRef = useRef(opts.onRejected);
  onRejectedRef.current = opts.onRejected;

  /** Убирает сообщение из ожидающих и возвращает его. */
  const settle = useCallback((clientMsgId: string) => {
    clearTimeout(ackTimers.current.get(clientMsgId));
    ackTimers.current.delete(clientMsgId);
    const item = pendingRef.current.find((p) => p.clientMsgId === clientMsgId);
    setPending((list) => list.filter((p) => p.clientMsgId !== clientMsgId));
    return item;
  }, []);

  useEffect(() => {
    if (userId === undefined) return;
    let closed = false;
    let attempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      clearTimeout(reconnectTimer);
      const socket = new WebSocket(wsUrl || defaultWsUrl());
      socketRef.current = socket;
      let tokenRefreshed = false;

      const authenticate = async (refresh: boolean) => {
        const token = await getAccessToken(refresh);
        if (token && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "auth", token }));
      };

      /** Догружает сообщения, пропущенные за время обрыва. */
      const catchUp = async (sessionId: string | null, afterSeq: number) => {
        let after: number | null = afterSeq;
        while (after !== null && !closed) {
          const page: LiveHistory = await getLiveHistory({ after, limit: 100 });
          if (page.sessionId !== sessionId) return;
          setFeed((f) => (f.sessionId === sessionId ? append(f, page.messages) : f));
          after = page.nextCursor;
        }
      };

      const onFrame = (frame: LiveFrame) => {
        switch (frame.type) {
          case "hello": {
            const { type: _type, history, ...next } = frame;
            setCurrent(next);
            const known = feedRef.current;
            const last = known.messages[known.messages.length - 1];
            if (known.sessionId !== history.sessionId || !last) {
              setFeed(toFeed(history));
            } else if (history.messages.length && history.messages[0].seq > last.seq) {
              // Снимок не дотягивается до того, что уже показано, — между ними дыра.
              catchUp(history.sessionId, last.seq).catch(() => setFeed(toFeed(history)));
            } else {
              setFeed((f) => append(f, history.messages));
            }
            return;
          }
          case "auth.ok":
            setCanWrite(true);
            return;
          case "stream.status": {
            const { type: _type, ...status } = frame;
            setCurrent((c) => (c ? { ...c, ...status } : c));
            // Новый эфир — новая лента. После конца эфира прежнюю оставляем на экране.
            if (status.sessionId && status.sessionId !== feedRef.current.sessionId) {
              setFeed({ sessionId: status.sessionId, messages: [], hasOlder: false });
            }
            return;
          }
          case "chat.message":
            setFeed((f) => append(f, [frame.message]));
            return;
          case "chat.ack":
            settle(frame.clientMsgId);
            setFeed((f) => append(f, [frame.message]));
            return;
          case "error": {
            const rejected = frame.clientMsgId ? settle(frame.clientMsgId) : undefined;
            if (rejected) {
              onRejectedRef.current(rejected.content);
              setError({ code: frame.code, retryAfterMs: frame.retryAfterMs });
            }
            if (frame.code === "UNAUTHORIZED") {
              setCanWrite(false);
              // Токен истёк: один раз обновляем и представляемся заново.
              if (!tokenRefreshed) {
                tokenRefreshed = true;
                void authenticate(true);
              }
            }
          }
        }
      };

      socket.onopen = () => {
        if (userId) void authenticate(false);
      };
      socket.onmessage = (event) => {
        if (closed) return;
        attempt = 0;
        onFrame(JSON.parse(event.data) as LiveFrame);
      };
      socket.onclose = () => {
        if (closed) return;
        setCanWrite(false);
        const delay = Math.min(RECONNECT_BASE_MS * 2 ** attempt, RECONNECT_MAX_MS);
        attempt += 1;
        // Разброс, чтобы после рестарта API зрители не вернулись все разом.
        reconnectTimer = setTimeout(connect, delay * (0.5 + Math.random() / 2));
      };
    };

    connect();
    return () => {
      closed = true;
      clearTimeout(reconnectTimer);
      setCanWrite(false);
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [wsUrl, userId, settle]);

  useEffect(() => {
    const timers = ackTimers.current;
    return () => timers.forEach((timer) => clearTimeout(timer));
  }, []);

  const send = useCallback((content: string) => {
    const socket = socketRef.current;
    if (socket?.readyState !== WebSocket.OPEN) return false;
    // crypto.randomUUID есть только в https/localhost, а здесь хватит уникальности в пределах вкладки.
    const clientMsgId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    socket.send(JSON.stringify({ type: "chat.send", clientMsgId, content }));
    setError(null);
    setPending((list) => [...list, { clientMsgId, content, failed: false }]);
    ackTimers.current.set(
      clientMsgId,
      setTimeout(() => {
        setPending((list) => list.map((p) => (p.clientMsgId === clientMsgId ? { ...p, failed: true } : p)));
      }, ACK_TIMEOUT_MS),
    );
    return true;
  }, []);

  const loadOlder = useCallback(async () => {
    const { sessionId, messages } = feedRef.current;
    if (!messages.length) return;
    setLoadingOlder(true);
    try {
      const page = await getLiveHistory({ before: messages[0].seq });
      setFeed((f) =>
        f.sessionId === sessionId && page.sessionId === sessionId
          ? { ...f, messages: mergeMessages(page.messages, f.messages), hasOlder: page.nextCursor !== null }
          : f,
      );
    } catch {
      setError({ code: "INTERNAL" });
    } finally {
      setLoadingOlder(false);
    }
  }, []);

  return {
    current,
    feed,
    pending,
    error,
    canWrite,
    loadingOlder,
    send,
    loadOlder,
    clearError: useCallback(() => setError(null), []),
  };
}
