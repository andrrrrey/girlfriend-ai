"use client";

import React, { useState } from "react";
import { useT } from "../../context/language";

export interface FilterOption { value: string; label: string; count?: number }
/** Подгруппа внутри раздела (например, «Цвет волос» в разделе «Внешность»). */
export interface FilterFacet { key: string; label?: string; options: FilterOption[] }
export interface FilterSection { key: string; label: string; facets: FilterFacet[] }

interface Props {
  sections: FilterSection[];
  isSelected: (value: string) => boolean;
  onToggle: (value: string) => void;
  onReset: () => void;
  /** Выбранные значения, которых нет в разделах (старые предпочтения и т.п.) — тоже показываем чипами. */
  extraSelected?: FilterOption[];
}

const CSS = `
  .fg-root { display: flex; flex-direction: column; gap: 10px; width: 100%; }
  .fg-row { display: flex; flex-wrap: wrap; gap: 8px; }
  .fg-btn, .fg-chip, .fg-picked, .fg-reset {
    display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px; border-radius: 8px;
    border: 1px solid #313131; background: #1a1a1a; color: #fff; font-size: 13px; font-weight: 600;
    font-family: var(--font-main); cursor: pointer; white-space: nowrap; max-width: 100%;
    transition: border-color .15s ease, background .15s ease, color .15s ease;
  }
  .fg-btn:hover, .fg-chip:hover { border-color: #5b5b5b; }
  .fg-btn.on, .fg-btn.open { border-color: #f95bad; background: rgba(249,91,173,0.12); }
  .fg-btn svg { transition: transform .15s ease; }
  .fg-btn.open svg { transform: rotate(180deg); }
  .fg-badge {
    min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: #f95bad; color: #fff;
    font-size: 11px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center;
  }
  .fg-panel {
    border: 1px solid #313131; border-radius: 10px; background: #151515; padding: 14px;
    display: flex; flex-direction: column; gap: 14px; max-height: 320px; overflow-y: auto;
  }
  .fg-facet { display: flex; flex-direction: column; gap: 8px; }
  .fg-facet-title { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; color: #848484; }
  .fg-chip { height: 30px; background: transparent; color: #bbb; font-weight: 500; }
  .fg-chip.on { color: #f95bad; border-color: #f95bad; background: rgba(249,91,173,0.12); }
  .fg-chip-count { color: #6b6b6b; font-size: 11px; }
  .fg-picked { height: 28px; background: rgba(249,91,173,0.12); border-color: rgba(249,91,173,0.5); font-weight: 500; font-size: 12px; }
  .fg-reset { height: 28px; background: transparent; border-color: transparent; color: #f95bad; font-size: 12px; }
`;

/**
 * Фильтры по разделам: ряд кнопок-разделов, под ним — панель значений открытого
 * раздела и строка выбранного. Внутри подгруппы значения складываются (ИЛИ),
 * между подгруппами — сужают выдачу (И); это считает сервер.
 */
export default function FilterGroups({ sections, isSelected, onToggle, onReset, extraSelected = [] }: Props) {
  const { t } = useT();
  const [openKey, setOpenKey] = useState<string | null>(null);
  const open = sections.find((x) => x.key === openKey) ?? null;
  const picked = [
    ...sections.flatMap((sec) => sec.facets.flatMap((f) => f.options)).filter((o) => isSelected(o.value)),
    ...extraSelected,
  ];
  if (sections.length === 0 && picked.length === 0) return null;

  return (
    <div className="fg-root">
      <style>{CSS}</style>
      <div className="fg-row">
        {sections.map((sec) => {
          const n = sec.facets.reduce((acc, f) => acc + f.options.filter((o) => isSelected(o.value)).length, 0);
          const isOpen = sec.key === openKey;
          return (
            <button
              key={sec.key}
              type="button"
              className={`fg-btn${n ? " on" : ""}${isOpen ? " open" : ""}`}
              aria-expanded={isOpen}
              onClick={() => setOpenKey(isOpen ? null : sec.key)}
            >
              {sec.label}
              {n > 0 && <span className="fg-badge">{n}</span>}
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#969696" strokeWidth="2" aria-hidden><path d="M6 9l6 6 6-6" /></svg>
            </button>
          );
        })}
      </div>

      {open && (
        <div className="fg-panel" role="group" aria-label={open.label}>
          {open.facets.map((f) => (
            <div className="fg-facet" key={f.key}>
              {f.label && open.facets.length > 1 && <span className="fg-facet-title">{f.label}</span>}
              <div className="fg-row">
                {f.options.map((o) => {
                  const on = isSelected(o.value);
                  return (
                    <button key={o.value} type="button" className={`fg-chip${on ? " on" : ""}`} aria-pressed={on} onClick={() => onToggle(o.value)}>
                      {o.label}
                      {o.count != null && <span className="fg-chip-count">{o.count}</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {picked.length > 0 && (
        <div className="fg-row">
          {picked.map((o) => (
            <button key={o.value} type="button" className="fg-picked" onClick={() => onToggle(o.value)} aria-label={`${o.label} ×`}>
              {o.label} <span aria-hidden>×</span>
            </button>
          ))}
          <button type="button" className="fg-reset" onClick={onReset}>{t("filters.reset")}</button>
        </div>
      )}
    </div>
  );
}
