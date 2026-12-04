#!/usr/bin/env python3
"""
Собирает apps/web/lib/optionPackLabels.generated.ts из apps/migrator/data/option-pack/pack.json.

Сайт часто показывает опцию генерации только по сохранённому имени
(выбранные теги, профиль персонажа, теги персонажей). Имя в БД — русское
(«Обнажена») или английский ключ («tongue_out», «pixie»), поэтому без этого
справочника подпись не переводилась на язык интерфейса.

Справочник: ключ (нижний регистр) → индекс набора подписей {en,ru,de,fr}.
Ключи: имя строки БД (target.name), код варианта (как есть и с пробелами),
подписи на всех языках, а также имена групп/разделов. Если подпись на каком-то
языке совпадает у двух разных вариантов — такой ключ неоднозначен и не пишется
(имена и коды приоритетнее подписей).

Запуск: python3 scripts/build-web-option-labels.py
(вызывается и в конце scripts/build-option-pack.py).
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PACK = ROOT / "apps" / "migrator" / "data" / "option-pack" / "pack.json"
OUT = ROOT / "apps" / "web" / "lib" / "optionPackLabels.generated.ts"
LANGS = ("en", "ru", "de", "fr")


def norm(s: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[_]+", " ", s.strip().lower().replace("ё", "е")))


def main() -> None:
    pack = json.loads(PACK.read_text(encoding="utf-8"))
    sets: list = []
    set_index: dict = {}

    def add_set(labels: dict) -> int:
        tup = tuple(labels.get(l, "") for l in LANGS)
        if tup not in set_index:
            set_index[tup] = len(sets)
            sets.append(tup)
        return set_index[tup]

    strong: dict = {}  # имена/коды — однозначные
    weak: dict = {}  # подписи — могут совпадать у разных вариантов
    weak_conflicts: set = set()

    def put_strong(key: str, idx: int) -> None:
        k = norm(key)
        if k and k not in strong:
            strong[k] = idx

    def put_weak(key: str, idx: int) -> None:
        k = norm(key)
        if not k:
            return
        if k in weak and weak[k] != idx:
            weak_conflicts.add(k)
        weak.setdefault(k, idx)

    for item in pack["items"]:
        idx = add_set(item["labels"])
        put_strong(item["target"]["name"], idx)
        put_strong(item["code"], idx)
        for lang in LANGS:
            put_weak(item["labels"].get(lang, ""), idx)

    for name, labels in list(pack["groups"].items()) + list(pack["sections"].items()):
        idx = add_set(labels)
        put_strong(name, idx)
        for lang in LANGS:
            put_weak(labels.get(lang, ""), idx)

    keys = dict(strong)
    for k, idx in weak.items():
        if k not in keys and k not in weak_conflicts:
            keys[k] = idx

    lines = [
        "// СГЕНЕРИРОВАНО scripts/build-web-option-labels.py из apps/migrator/data/option-pack/pack.json.",
        "// Не править руками — перегенерировать скриптом после обновления пака.",
        "",
        "/** Наборы подписей [en, ru, de, fr]. */",
        "export const PACK_LABEL_SETS: ReadonlyArray<readonly [string, string, string, string]> = [",
    ]
    lines += [f"  {json.dumps(list(t), ensure_ascii=False)}," for t in sets]
    lines += [
        "];",
        "",
        "/** Ключ (нижний регистр, `_` → пробел, ё → е) → индекс в PACK_LABEL_SETS. */",
        "export const PACK_LABEL_KEYS: Readonly<Record<string, number>> = {",
    ]
    lines += [f"  {json.dumps(k, ensure_ascii=False)}: {v}," for k, v in sorted(keys.items())]
    lines += ["};", ""]
    OUT.write_text("\n".join(lines), encoding="utf-8")
    print(f"{OUT.relative_to(ROOT)}: {len(sets)} label sets, {len(keys)} keys ({len(weak_conflicts)} ambiguous labels skipped)")


if __name__ == "__main__":
    main()
