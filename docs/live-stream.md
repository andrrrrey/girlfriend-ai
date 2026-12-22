# Прямой эфир (/live)

Живое видео персонажа и чат зрителей. Смотреть и читать чат может любой, писать — только
вошедшие пользователи. Персонаж отвечает голосом в видео, текстовых ответов в чате нет.

```
Unity → OBS → relay-kit ──HTTP-FLV / HLS──▶ браузер
                 ▲
API ─ GET  /internal/status      (раз в 2 с: идёт ли эфир)
    ─ POST /internal/site-chat   (сообщения зрителей → Unity)
API ◀─ WebSocket /live/ws ─▶ браузер
```

relay-kit, Unity, OBS и сервер HLS (MediaMTX) — внешние системы, в этом репозитории их нет.

## Код

| Где | Что |
|---|---|
| `apps/api/src/live-stream/stream-status.service.ts` | опрос relay-kit, сессии эфира |
| `apps/api/src/live-stream/live-chat.gateway.ts` | WebSocket: авторизация, лимиты соединений |
| `apps/api/src/live-stream/live-chat.service.ts` | история, отправка, модерация, срок хранения |
| `apps/api/src/live-stream/live-settings.service.ts` | настройки из админки |
| `apps/web/app/live/` | страница: плеер и чат |
| `apps/web/lib/live.ts` | типы и опрос «идёт ли эфир» для меню и плашек |

## Настройка

Всё задаётся в админке: **«Прямой эфир»** (`/admin/live`). Изменения применяются за несколько секунд без деплоя.

| Поле | Что вписать |
|---|---|
| Персонаж | кто ведёт эфир |
| Ссылка на видео | полный `https://` адрес FLV-потока, например `https://video.example.com/live/unity.flv` |
| Ссылка на видео для iPhone | полный `https://` адрес HLS из MediaMTX (`…/index.m3u8`), необязательно |
| Адрес relay-kit | внутренний API, порт 3100 |
| Токен relay-kit | значение `INTERNAL_API_TOKEN` в **relay-kit**; это не `INTERNAL_API_TOKEN` сайта |
| Имя потока | `/live/unity`, если в OBS не задано другое |

- «Проверить связь» показывает, отвечает ли relay-kit, подходит ли токен и идёт ли поток.
- У теста и прода настройки свои. Если оба смотрят на один relay-kit, сообщения с теста попадут в боевой эфир.
- Токен шифруется ключом `SECRETS_ENC_KEY` (он же нужен для ключей платёжных систем).
- relay-kit и MediaMTX отдают видео с CORS для домена сайта. `/internal/*` наружу не публиковать.

Лимиты чата (`LIVE_CHAT_*`, `LIVE_WS_*`, `LIVE_OFFLINE_GRACE_MS`) имеют значения по умолчанию и описаны
в `packages/config/src/env.ts`. Числовые переменные нельзя оставлять пустыми.

### Как WebSocket доходит до api

Контейнер `web` сам передаёт `/live/ws` в api по `API_INTERNAL_URL` (`apps/web/server-with-live-ws.js`),
отдельный маршрут не нужен. Балансировщик должен пропускать WebSocket до `web`; на проде это
работает (проверено 22.12.2026).

- `LIVE_WS_URL` в **web** нужна, только если WebSocket живёт на другом адресе.
- api принимает соединения со страницы того же домена и с `WEB_URL`; другие домены — `LIVE_WS_ORIGINS`.
- `LIVE_WS_TRUSTED_PROXIES` — сколько прокси перед `web` дописывают `X-Forwarded-For` (по умолчанию 1).
  При неверном числе лимит сообщений по IP станет общим для всех зрителей или его можно будет обойти.

## Протокол WebSocket

Клиент: `{type:"auth", token}`, `{type:"chat.send", clientMsgId, content}`.
Сервер: `hello` (статус + последние 50 сообщений), `auth.ok`, `chat.ack`, `chat.message`,
`stream.status`, `error` с кодом `BAD_REQUEST | TOO_LONG | RATE_LIMIT | OFFLINE | UNAUTHORIZED | FORBIDDEN | INTERNAL`.

- Без `auth` соединение только читает. Ник и автора определяет сервер по профилю.
- Срок токена и существование аккаунта проверяются при каждой отправке.
- В relay-kit `viewerId` — id пользователя: память персонажа о зрителе привязана к аккаунту.
- Сообщение проверяется словарём модерации и LLM. Если LLM не ответила за 5 секунд, хватает словаря.
- Сообщения завершённых эфиров удаляются через 30 дней.

## Локальная проверка

```bash
node scripts/live-relay-stub.mjs
```

В админке: адрес relay-kit `http://localhost:3100` (если api в Docker — `http://host.docker.internal:3100`),
токен `dev-relay-token`, ссылка на видео `http://localhost:3100/live/unity.flv`.
Эфир включает `curl -X POST localhost:3100/on`.
