"use client";

import Link from "next/link";
import React from "react";
import { useT } from "../../context/language";
import { useLiveCurrent } from "../../lib/live";

/** Плашка «сейчас в эфире». С characterId — только если эфир ведёт этот персонаж. */
export default function LiveBanner({ characterId }: { characterId?: string }) {
  const { t } = useT();
  const current = useLiveCurrent();
  if (!current?.live || !current.character) return null;
  if (characterId && current.character.id !== characterId) return null;
  return (
    <Link href="/live" className="live-banner">
      <span className="live-tag">LIVE</span>
      <span>{t("live.banner", { name: current.character.name })}</span>
    </Link>
  );
}
