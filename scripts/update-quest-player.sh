#!/usr/bin/env bash
# Обновляет проигрыватель игр-свиданий из пакета студии квестов.
#   scripts/update-quest-player.sh <папка пакета>     (например .games-package)
# Копирует engine/player как есть и вставляет в game.html / chat.html одну строку — мост сайта
# /quest-site.js (apps/web/public/quest-site.js). Подробности — docs/games.md.
set -euo pipefail
PKG="${1:?укажите папку распакованного пакета}"
SRC="$PKG/engine/player"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PUB="$ROOT/apps/web/public"

for f in game.html chat.html quest_engine.js quest_audio.js quest_icons.js quest_common.js quest_theme.css; do
  [ -f "$SRC/$f" ] || { echo "нет $SRC/$f" >&2; exit 1; }
done

# скрипты и стили — под теми же адресами, что в эталонном server.py: /quest-engine.js и т.д.
cp "$SRC/quest_engine.js" "$PUB/quest-engine.js"
cp "$SRC/quest_audio.js"  "$PUB/quest-audio.js"
cp "$SRC/quest_icons.js"  "$PUB/quest-icons.js"
cp "$SRC/quest_common.js" "$PUB/quest-common.js"
cp "$SRC/quest_theme.css" "$PUB/quest-theme.css"

mkdir -p "$PUB/quest-player"
for v in game chat; do
  out="$PUB/quest-player/$v.html"
  grep -q '<script src="/quest-common.js"></script>' "$SRC/$v.html" || { echo "$v.html: не найдено подключение quest-common.js" >&2; exit 1; }
  sed 's#<script src="/quest-common.js"></script>#<script src="/quest-common.js"></script>\n<script src="/quest-site.js"></script>#' "$SRC/$v.html" > "$out"
  grep -q '/quest-site.js' "$out" || { echo "$v.html: мост не вставлен" >&2; exit 1; }
done
echo "Проигрыватель обновлён в $PUB"
