/**
 * Структурированные фильтры каталога персонажей (чистые функции).
 *
 * Раньше фильтр был одним списком из Character.tags, где вперемешку лежали
 * телосложение, раса, хобби и фетиши. Теперь значения раскладываются по группам
 * из полей personality. Значение фильтра — «группа:значение» (`ethnicity:asian`):
 * внутри группы выбранное объединяется через ИЛИ, между группами — через И.
 * Значение без группы — старый тег (сохранённые предпочтения): все такие теги
 * вместе образуют одну группу и ищутся по Character.tags, как раньше.
 */
import { slugify } from "./character-normalize";

export const FACET_KEYS = [
  "body", "hair", "eyes", "ethnicity", "character", "lifestyle",
  "hobby", "kink", "orientation", "relationship", "work", "other",
] as const;
export type FacetKey = (typeof FACET_KEYS)[number];

export interface FacetRow {
  id: string;
  tags: string[] | null;
  personality: Record<string, unknown> | null;
}

export interface FacetGroup {
  group: FacetKey;
  options: { value: string; count: number }[];
}

/** Поле personality → группа фильтра. */
const FIELD_BY_FACET: Partial<Record<FacetKey, string>> = {
  body: "bodyType",
  hair: "hairColor",
  eyes: "eyeColor",
  ethnicity: "ethnicity",
  character: "personality",
  lifestyle: "lifestyle",
  hobby: "hobbies",
  kink: "kinks",
  orientation: "orientation",
  relationship: "relationshipType",
  work: "work",
};

/** Поля, которые запрашиваются из personality (весь JSON с биографией не нужен). */
export const FACET_FIELDS = Object.values(FIELD_BY_FACET);

/** Одно и то же под разными именами из разных справочников → одно значение. */
const SYNONYMS: Partial<Record<FacetKey, Record<string, string>>> = {
  ethnicity: {
    caucasian: "european",
    arabic: "arabian",
    black: "african",
    latino: "latina",
    hispanic: "latina",
  },
};

/** Каноничное значение группы: slug без префикса пака (`type_petite` → `petite`). */
function canonical(group: FacetKey, raw: unknown): string {
  const slug = slugify(String(raw ?? "")).replace(/^(type|body|hair|color|style)_/, "");
  return SYNONYMS[group]?.[slug] ?? slug;
}

/** Значения персонажа по группам. */
export function characterFacets(row: FacetRow): Map<FacetKey, Set<string>> {
  const out = new Map<FacetKey, Set<string>>();
  const p = row.personality ?? {};
  const covered = new Set<string>();
  for (const [group, field] of Object.entries(FIELD_BY_FACET) as [FacetKey, string][]) {
    const raw = p[field];
    const list = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
    const values = new Set<string>();
    for (const item of list) {
      const value = canonical(group, item);
      if (!value) continue;
      values.add(value);
      covered.add(value);
      covered.add(slugify(String(item)));
    }
    if (values.size) out.set(group, values);
  }
  // Свободные теги, которых нет ни в одном поле, — «Прочее».
  const other = new Set((row.tags ?? []).map((t) => slugify(t)).filter((t) => t && !covered.has(t)));
  if (other.size) out.set("other", other);
  return out;
}

/** Группы фильтров с количеством персонажей; пустые группы и группы из exclude не отдаём. */
export function buildFacetGroups(rows: FacetRow[], exclude: FacetKey[] = []): FacetGroup[] {
  const counts = new Map<FacetKey, Map<string, number>>();
  for (const row of rows) {
    for (const [group, values] of characterFacets(row)) {
      const m = counts.get(group) ?? new Map<string, number>();
      for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
      counts.set(group, m);
    }
  }
  return FACET_KEYS.filter((g) => counts.has(g) && !exclude.includes(g)).map((group) => ({
    group,
    options: [...counts.get(group)!.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([value, count]) => ({ value, count })),
  }));
}

/** Подходит ли персонаж под выбранные значения фильтров. */
export function matchesFacets(row: FacetRow, selected: string[]): boolean {
  const byGroup = new Map<FacetKey, string[]>();
  const legacy: string[] = [];
  for (const item of selected) {
    const i = item.indexOf(":");
    const group = item.slice(0, i) as FacetKey;
    if (i > 0 && FACET_KEYS.includes(group)) {
      byGroup.set(group, [...(byGroup.get(group) ?? []), item.slice(i + 1)]);
    } else {
      legacy.push(item);
    }
  }
  if (legacy.length && !legacy.some((t) => (row.tags ?? []).includes(t))) return false;
  if (!byGroup.size) return true;
  const own = characterFacets(row);
  for (const [group, values] of byGroup) {
    const set = own.get(group);
    if (!set || !values.some((v) => set.has(v))) return false;
  }
  return true;
}
