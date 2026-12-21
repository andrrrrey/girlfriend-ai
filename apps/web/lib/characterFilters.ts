import type { CharacterFacetGroup } from "./api";
import type { FilterOption, FilterSection } from "../app/components/FilterGroups";
import type { Lang, TKey } from "./i18n";
import { formatTag } from "./tags";

/** Разделы фильтров каталога и группы сервера внутри них (порядок — как на экране). */
const SECTIONS: { key: string; labelKey: TKey; groups: string[] }[] = [
  { key: "look", labelKey: "filterGroup.look", groups: ["body", "hair", "eyes"] },
  { key: "ethnicity", labelKey: "filterGroup.ethnicity", groups: ["ethnicity"] },
  { key: "character", labelKey: "filterGroup.character", groups: ["character"] },
  { key: "hobby", labelKey: "filterGroup.hobby", groups: ["hobby"] },
  { key: "kink", labelKey: "filterGroup.kink", groups: ["kink"] },
  { key: "orientation", labelKey: "filterGroup.orientation", groups: ["orientation"] },
  { key: "relationship", labelKey: "filterGroup.relationship", groups: ["relationship"] },
  { key: "life", labelKey: "filterGroup.life", groups: ["lifestyle", "work"] },
  { key: "other", labelKey: "filterGroup.other", groups: ["other"] },
];

type TFn = (key: TKey) => string;

/** Ответ GET /characters/filters → разделы для FilterGroups. */
export function characterFilterSections(groups: CharacterFacetGroup[], t: TFn, lang: Lang): FilterSection[] {
  const byKey = new Map(groups.map((g) => [g.group, g]));
  return SECTIONS.map((sec) => ({
    key: sec.key,
    label: t(sec.labelKey),
    facets: sec.groups
      .filter((g) => byKey.get(g)?.options.length)
      .map((g) => ({
        key: g,
        label: t(`filterGroup.${g}` as TKey),
        options: byKey.get(g)!.options.map((o) => ({ value: `${g}:${o.value}`, label: formatTag(o.value, lang), count: o.count })),
      })),
  })).filter((sec) => sec.facets.length > 0);
}

/** Выбранные значения, которых нет среди показанных: старые теги без группы или другой режим 18+. */
export function extraSelectedFilters(selected: string[], sections: FilterSection[], lang: Lang): FilterOption[] {
  const known = new Set(sections.flatMap((s) => s.facets.flatMap((f) => f.options.map((o) => o.value))));
  return selected
    .filter((v) => !known.has(v))
    .map((v) => ({ value: v, label: formatTag(v.slice(v.indexOf(":") + 1), lang) }));
}

/** Разделы фильтров галереи: группы тегов приходят с сервера (gallery-filters.ts). */
const GALLERY_SECTIONS: { key: string; labelKey: TKey; groups: string[] }[] = [
  { key: "look", labelKey: "filterGroup.look", groups: ["body", "hair", "features"] },
  { key: "ethnicity", labelKey: "filterGroup.ethnicity", groups: ["ethnicity"] },
  { key: "clothing", labelKey: "filterGroup.clothing", groups: ["clothing"] },
  { key: "place", labelKey: "filterGroup.place", groups: ["place"] },
  { key: "shot", labelKey: "filterGroup.shot", groups: ["shot"] },
];

export function galleryFilterSections(tags: { tag: string; group: string; count: number }[], t: TFn): FilterSection[] {
  return GALLERY_SECTIONS.map((sec) => ({
    key: sec.key,
    label: t(sec.labelKey),
    facets: sec.groups
      .map((g) => ({
        key: g,
        label: t(`filterGroup.${g}` as TKey),
        options: tags.filter((x) => x.group === g).map((x) => ({ value: x.tag, label: t(`galleryTag.${x.tag}` as TKey), count: x.count })),
      }))
      .filter((f) => f.options.length > 0),
  })).filter((sec) => sec.facets.length > 0);
}
