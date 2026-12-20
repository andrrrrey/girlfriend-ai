"use client";

/**
 * Пометка для неанглийского интерфейса: юридические документы публикуются на английском,
 * и именно английская версия имеет юридическую силу.
 */

import { useT } from "../../context/language";

const TEXT: Record<string, string> = {
  ru: "Юридические документы VirtFlirt публикуются на английском языке. Юридическую силу имеет английская версия.",
  de: "Die rechtlichen Dokumente von VirtFlirt werden auf Englisch veröffentlicht. Maßgeblich ist die englische Fassung.",
  fr: "Les documents juridiques de VirtFlirt sont publiés en anglais. Seule la version anglaise fait foi.",
};

export default function LegalLangNotice() {
  const { lang } = useT();
  const text = TEXT[lang];
  if (!text) return null;
  return <div className="legal-lang-notice">{text}</div>;
}
