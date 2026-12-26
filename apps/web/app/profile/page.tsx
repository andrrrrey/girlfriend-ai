"use client";

import { Icon } from "../components/icons";
import React, { useState, useRef, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "../../context/auth";
import { useT } from "../../context/language";
import type { TKey } from "../../lib/i18n";
import { users, chatProfiles, characters, resizedMediaUrl, type ChatProfile } from "../../lib/api";
import { useContentMode } from "../../context/contentMode";
import { CHARACTER_STYLES } from "../../lib/styles";
import { stylePreview } from "../../lib/stylePreview";
import { AGE_RANGES, type UserPreferences } from "../../lib/preferences";
import { characterFilterSections, extraSelectedFilters } from "../../lib/characterFilters";
import FilterGroups from "../components/FilterGroups";
import type { CharacterFacetGroup } from "../../lib/api";
import SubscriptionBlock from "../components/SubscriptionBlock";

type Tab = "subscription" | "account" | "preferences" | "chat-profiles";

/* ═══════════════════════════════════════
   CSS  (pp- prefix)
═══════════════════════════════════════ */
const CSS = `
/* ── Page wrapper ── */
.pp-wrap {
  padding: 24px 32px;
  max-width: 900px;
  min-width: 0;
  width: 100%;
  box-sizing: border-box;
  margin: 0 auto;
  font-family: var(--font-main);
  color: #fff;
}

/* ── Hero (user header) ── */
.pp-hero {
  display: flex;
  align-items: center;
  gap: 16px;
  padding-bottom: 24px;
  border-bottom: 1px solid #252525;
  margin-bottom: 24px;
}
.pp-hero-ava-wrap { position: relative; flex-shrink: 0; }
.pp-hero-ava {
  width: 56px; height: 56px;
  border-radius: 8px; border: 1px solid #313131;
  overflow: hidden; background: #1e1e1e;
  display: flex; align-items: center; justify-content: center;
}
.pp-hero-ava img { width: 100%; height: 100%; object-fit: cover; }
.pp-hero-badge {
  position: absolute; bottom: -4px; left: -4px;
  width: 20px; height: 20px; border-radius: 50%;
  background: #F95BAD; border: 2px solid #090909;
  display: flex; align-items: center; justify-content: center;
  cursor: pointer;
}
.pp-hero-info { display: flex; flex-direction: column; gap: 2px; }
.pp-hero-name {
  font-size: 28px; font-weight: 700; font-family: var(--font-main);
  line-height: 1.1; color: #fff;
}
.pp-hero-handle {
  font-size: 12px; font-weight: 500; font-family: var(--font-main);
  color: #d0d0d0;
}
.pp-hero-logout {
  margin-left: auto; flex-shrink: 0;
  display: flex; align-items: center; gap: 8px;
  height: 38px; padding: 0 16px;
  background: transparent; border: 1px solid #313131; border-radius: 8px;
  color: #E36466; font-size: 12px; font-weight: 500; font-family: var(--font-main);
  cursor: pointer; transition: border-color 0.2s;
}
.pp-hero-logout:hover { border-color: #E36466; }

/* ── Tabs ── */
.pp-tabs { display: flex; width: 100%; margin-bottom: 24px; }
.pp-tab {
  flex: 1 1 0%; min-width: 0; width: 0;
  display: flex; flex-direction: column; gap: 12px; align-items: center;
  cursor: pointer;
}
.pp-tab-label {
  font-size: 12px; font-weight: 500; font-family: var(--font-main);
  text-align: center; width: 100%; color: #969696;
  line-height: 1; user-select: none;
}
.pp-tab-active .pp-tab-label { color: #fff; }
.pp-tab-line { height: 2px; border-radius: 1px; width: 100%; background: #30272b; }
.pp-tab-active .pp-tab-line {
  background: #f95bad;
  box-shadow: 0 0 5px 1px rgba(228,0,120,0.6);
  filter: blur(0.5px);
}

/* ── Admin link ── */
.pp-admin-link {
  display: inline-flex; align-items: center; gap: 8px;
  height: 30px; background: #1e1e1e; border: 1px solid rgba(228,0,120,0.3);
  border-radius: 4px; color: #f95bad; font-size: 12px; font-weight: 500;
  font-family: var(--font-main); padding: 0 14px;
  text-decoration: none; margin-bottom: 16px; transition: border-color 0.2s;
}
.pp-admin-link:hover { border-color: #f95bad; }

/* ── Subscription ── */
.pp-sub { display: flex; gap: 8px; align-items: flex-start; }
.pp-sub-card {
  flex: 0 0 300px; width: 300px; min-height: 416px;
  border: 1px solid rgba(255,153,206,0.6); border-radius: 4px;
  padding: 20px 16px; display: flex; flex-direction: column; gap: 12px;
  align-items: center; text-align: center;
  background:
    radial-gradient(circle 160px at 50% 60%, rgba(200,40,110,0.55) 0%, rgba(100,15,60,0.25) 50%, transparent 72%),
    linear-gradient(180deg, #0d080e 0%, #120a12 100%);
}
.pp-sub-icon {
  width: 54px; height: 54px;
  background: #1e1e1e; border: 0.8px solid rgba(228,0,120,0.3);
  border-radius: 8px; display: flex; align-items: center; justify-content: center;
}
.pp-sub-title {
  font-size: 32px; font-weight: 700; font-family: var(--font-main);
  line-height: 1; color: #fff;
}
.pp-sub-price { display: flex; gap: 6px; align-items: flex-end; justify-content: center; }
.pp-sub-amount {
  font-size: 32px; font-weight: 700; font-family: var(--font-main);
  line-height: 1; color: #fff;
}
.pp-sub-period {
  font-size: 12px; font-weight: 500; font-family: var(--font-main);
  color: #d0d0d0; margin-bottom: 4px;
}
.pp-sub-charge {
  background: rgba(0,0,0,0.35); height: 28px; border-radius: 4px;
  display: flex; align-items: center; justify-content: center; padding: 0 12px;
  font-size: 11px; font-weight: 500; font-family: var(--font-main);
  color: #d0d0d0; white-space: nowrap; width: 100%;
}
.pp-sub-spacer { flex: 1; }
.pp-sub-btns { display: flex; flex-direction: column; gap: 8px; width: 100%; }
.pp-btn-grad {
  display: flex; align-items: center; justify-content: center;
  height: 38px; border-radius: 4px;
  background: linear-gradient(90deg, #f95bad, #ff0084);
  border: none; width: 100%; cursor: pointer;
  font-size: 14px; font-weight: 500; font-family: var(--font-main); color: #fff;
}
.pp-btn-grad:disabled { opacity: 0.6; cursor: not-allowed; }
.pp-btn-dark {
  display: flex; align-items: center; justify-content: center;
  height: 38px; border-radius: 4px;
  background: #121212; border: 1px solid #313131; width: 100%; cursor: pointer;
  font-size: 14px; font-weight: 500; font-family: var(--font-main); color: #fff;
}

/* Feature cards + comparison — single grid so rows always align */
.pp-sub-right { flex: 1; min-width: 0; }
.pp-feat-table {
  display: grid;
  grid-template-columns: 1fr 64px 76px;
  gap: 6px;
}
.pp-feat-card {
  background: #252525; border: 1px solid #313131; border-radius: 4px;
  padding: 10px 12px; display: flex; gap: 10px; align-items: center;
  font-size: 12px; font-weight: 500; font-family: var(--font-main); color: #fff;
}
.pp-feat-ico {
  width: 26px; height: 26px; flex-shrink: 0;
  background: rgba(48,39,43,0.5); border-radius: 4px;
  display: flex; align-items: center; justify-content: center; font-size: 13px;
}
.pp-cmp-cell {
  background: #1e1e1e; border: 1px solid #313131; border-radius: 4px;
  display: flex; align-items: center; justify-content: center;
}
.pp-cmp-head { text-align: center; font-size: 12px; font-weight: 700; font-family: var(--font-main); color: #969696; }
.pp-cmp-head.premium { color: #f95bad; }
.pp-cmp-val {
  font-size: 12px; font-weight: 500; font-family: var(--font-main); color: #d0d0d0;
}

/* ── Shared form primitives ── */
.pp-field { display: flex; flex-direction: column; gap: 8px; }
.pp-lbl {
  font-size: 12px; font-weight: 500; font-family: var(--font-main);
  color: #fff; display: flex; align-items: center; justify-content: space-between;
}
.pp-lbl-left { display: flex; align-items: center; gap: 6px; }
.pp-verified {
  font-size: 9px; font-weight: 500; color: #C1F0AA;
  border: 1px solid #C1F0AA; border-radius: 3px; padding: 1px 6px;
  background: rgba(193,240,170,0.08);
}
.pp-input {
  height: 38px; background: #121212; border: 1px solid #313131; border-radius: 4px;
  color: #fff; font-size: 12px; font-weight: 500; font-family: var(--font-main);
  padding: 0 12px; outline: none; width: 100%; box-sizing: border-box;
  transition: border-color 0.2s;
}
.pp-input:focus { border-color: #f95bad; }
.pp-input:disabled { color: #848484; cursor: not-allowed; }
.pp-input::placeholder { color: #969696; }
.pp-textarea {
  min-height: 180px; background: #121212; border: 1px solid #313131; border-radius: 4px;
  color: #fff; font-size: 12px; font-weight: 500; font-family: var(--font-main);
  padding: 10px 12px; outline: none; width: 100%; box-sizing: border-box;
  resize: vertical; line-height: 1.5; transition: border-color 0.2s;
}
.pp-textarea:focus { border-color: #f95bad; }
.pp-textarea::placeholder { color: #969696; }
.pp-feedback { font-size: 11px; font-family: var(--font-main); }
.pp-feedback.ok { color: #C1F0AA; }
.pp-feedback.err { color: #E36466; }
.pp-save-btn {
  display: inline-flex; align-items: center; justify-content: center;
  height: 38px; border-radius: 4px; padding: 0 24px;
  background: linear-gradient(90deg, #f95bad, #ff0084);
  border: none; cursor: pointer;
  font-size: 12px; font-weight: 500; font-family: var(--font-main); color: #fff;
}
.pp-save-btn:disabled { opacity: 0.6; cursor: not-allowed; }
.pp-cancel-btn {
  display: inline-flex; align-items: center; justify-content: center;
  height: 38px; border-radius: 4px; padding: 0 24px;
  background: #121212; border: 1px solid #313131; cursor: pointer;
  font-size: 12px; font-weight: 500; font-family: var(--font-main); color: #fff;
}
.pp-btn-sm {
  height: 30px; background: #121212; border: 1px solid #313131; border-radius: 4px;
  color: #fff; font-size: 12px; font-weight: 500; font-family: var(--font-main);
  padding: 0 14px; cursor: pointer; display: flex; align-items: center; gap: 6px;
  justify-content: center; white-space: nowrap; transition: border-color 0.2s;
}
.pp-btn-sm:hover { border-color: #f95bad; }

/* ── Account Info ── */
.pp-acc-grid {
  display: grid; grid-template-columns: 1fr 1fr; gap: 24px 32px; align-items: start;
}
@media (max-width: 768px) { .pp-acc-grid { grid-template-columns: 1fr; } }
.pp-acc-col { display: flex; flex-direction: column; gap: 20px; }
.pp-avatar-row { display: flex; gap: 12px; align-items: flex-start; }
.pp-avatar-box {
  width: 110px; height: 110px; flex-shrink: 0;
  border: 1px solid #313131; border-radius: 8px; overflow: hidden;
  position: relative; background: #1e1e1e;
}
.pp-avatar-box img { width: 100%; height: 100%; object-fit: cover; }
.pp-avatar-fade {
  position: absolute; inset: 0; pointer-events: none;
  background: linear-gradient(to bottom, rgba(9,9,9,0) 56%, rgba(9,9,9,0.8));
}
.pp-avatar-ph { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
.pp-avatar-right { display: flex; flex-direction: column; gap: 8px; }
.pp-avatar-btns { display: flex; flex-direction: column; gap: 8px; }
.pp-helper {
  font-size: 10px; font-weight: 500; font-family: var(--font-main);
  color: #848484; line-height: 1.3; display: flex; flex-direction: column;
}

/* Social links */
.pp-social-row {
  display: flex; align-items: center; gap: 8px;
}
.pp-social-row .pp-input { flex: 1; }
.pp-social-del {
  width: 30px; height: 30px; flex-shrink: 0;
  background: #121212; border: 1px solid #313131; border-radius: 4px;
  color: #E36466; cursor: pointer; display: flex; align-items: center; justify-content: center;
  transition: border-color 0.2s;
}
.pp-social-del:hover { border-color: #E36466; }
.pp-add-more {
  display: flex; align-items: center; justify-content: center; gap: 6px;
  height: 38px; background: #121212; border: 1px solid #313131; border-radius: 4px;
  color: #848484; font-size: 12px; font-weight: 500; font-family: var(--font-main);
  cursor: pointer; transition: border-color 0.2s, color 0.2s; width: 100%;
}
.pp-add-more:hover { border-color: #f95bad; color: #fff; }
.pp-delete-acc {
  display: flex; align-items: center; gap: 8px;
  background: transparent; border: none;
  color: #E36466; font-size: 12px; font-weight: 500; font-family: var(--font-main);
  cursor: pointer; padding: 0;
}

/* Password row */
.pp-pwd-row {
  display: flex; align-items: center; justify-content: space-between;
}
.pp-pwd-link {
  font-size: 11px; color: #f95bad; cursor: pointer; background: none; border: none;
  font-family: var(--font-main); font-weight: 500; padding: 0;
}
.pp-grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
@media (max-width: 600px) { .pp-grid-2 { grid-template-columns: 1fr; } }

/* Save / cancel bar */
.pp-acc-bottom {
  display: flex; justify-content: flex-end; gap: 8px;
  padding-top: 16px; border-top: 1px solid #252525; margin-top: 8px;
  grid-column: 1 / -1;
}

/* ── Preferences ── */
.pp-pref { display: flex; flex-direction: column; gap: 24px; }
.pp-section { display: flex; flex-direction: column; gap: 12px; }
.pp-section-lbl {
  font-size: 12px; font-weight: 500; font-family: var(--font-main); color: #fff;
}
.pp-style-grid { display: flex; gap: 10px; }
.pp-style-card {
  flex: 1 0 0; min-width: 0; max-width: 200px; aspect-ratio: 9 / 16; box-sizing: border-box;
  border-radius: 8px; border: 1px dashed #969696;
  overflow: hidden; position: relative; cursor: pointer;
  display: flex; align-items: center; justify-content: center; padding: 12px;
  box-sizing: border-box;
}
.pp-style-card.pp-active { border: 1px solid #f95bad; }
.pp-style-bg { position: absolute; inset: 0; background-size: cover; background-position: center top; }
.pp-style-overlay { position: absolute; inset: 0; background: rgba(0,0,0,0.5); }
.pp-style-name {
  position: relative; z-index: 1;
  font-size: 16px; font-weight: 700; font-family: var(--font-main);
  color: #fff; text-align: center; width: 100%;
  text-shadow: 0 1px 6px rgba(0,0,0,0.8);
}
.pp-drops { display: flex; flex-direction: column; gap: 8px; }
.pp-drop-row {
  display: flex; align-items: center; justify-content: space-between;
  background: #1e1e1e; height: 30px; border-radius: 4px;
  padding: 0 10px; position: relative; cursor: pointer;
}
.pp-drop-left { display: flex; align-items: center; gap: 4px; }
.pp-drop-lbl { font-size: 10px; font-weight: 500; font-family: var(--font-main); color: #969696; }
.pp-drop-val { font-size: 10px; font-weight: 500; font-family: var(--font-main); color: #fff; }
.pp-drop-sel { position: absolute; inset: 0; opacity: 0; cursor: pointer; width: 100%; height: 100%; }

/* Tags */
.pp-tags { display: flex; flex-wrap: wrap; gap: 8px; }
.pp-tag {
  padding: 6px 14px; border-radius: 20px;
  background: rgba(255,255,255,0.04); border: 0.8px solid #313131;
  color: #848484; font-size: 12px; font-weight: 500; font-family: var(--font-main);
  cursor: pointer; transition: all 0.15s; user-select: none; white-space: nowrap;
}
.pp-pref-status { margin-left: 10px; font-size: 12px; font-weight: 400; color: #848484; }
.pp-pref-hint { display: block; margin-top: 10px; font-size: 12px; color: #848484; }
.pp-tag:hover { border-color: rgba(249,91,173,0.4); color: #d0d0d0; }
.pp-tag.pp-tag-on {
  background: rgba(249,91,173,0.12); border-color: #f95bad; color: #f95bad;
}

/* ── Chat Profiles ── */
.pp-chats { display: flex; flex-direction: column; gap: 8px; }
.pp-chat-card {
  display: flex; gap: 8px; align-items: flex-start;
  background: #252525; padding: 6px; border-radius: 8px;
}
.pp-chat-ava {
  width: 40px; height: 40px; flex-shrink: 0;
  border-radius: 4px; background: #313131; overflow: hidden;
  display: flex; align-items: center; justify-content: center; color: #848484;
}
.pp-chat-ava img { width: 100%; height: 100%; object-fit: cover; }
.pp-chat-info { flex: 1 0 0; min-width: 0; display: flex; flex-direction: column; gap: 6px; align-self: center; }
.pp-chat-name { font-size: 12px; font-weight: 600; font-family: var(--font-main); color: #fff; }
.pp-chat-bio { font-size: 10px; font-weight: 500; font-family: var(--font-main); color: #848484; line-height: 1.3; }
.pp-chat-btn {
  width: 24px; height: 24px; flex-shrink: 0; align-self: center;
  border-radius: 8px; background: transparent; border: none;
  cursor: pointer; display: flex; align-items: center; justify-content: center;
  padding: 6px; box-sizing: border-box; color: #848484; backdrop-filter: blur(2px);
}
.pp-chat-create {
  display: flex; align-items: center; justify-content: center; gap: 8px;
  height: 30px; background: #121212; border: 1px solid #313131;
  border-radius: 4px; color: #fff; padding: 0 14px; cursor: pointer;
  font-size: 12px; font-weight: 500; font-family: var(--font-main);
  transition: border-color 0.2s;
}
.pp-chat-create:hover { border-color: #f95bad; }
.pp-chat-menu {
  position: absolute; top: 28px; right: 0; z-index: 10;
  display: flex; flex-direction: column; min-width: 110px;
  background: #252525; border: 1px solid #313131; border-radius: 8px;
  padding: 4px; overflow: hidden;
}
.pp-chat-menu button {
  background: transparent; border: none; text-align: left;
  padding: 8px 10px; border-radius: 6px; cursor: pointer;
  color: #fff; font-size: 12px; font-weight: 500; font-family: var(--font-main);
}
.pp-chat-menu button:hover { background: #313131; }
.pp-chat-menu .pp-chat-menu-del { color: #E36466; }
.pp-chat-form {
  display: flex; flex-direction: column; gap: 10px;
  background: #252525; padding: 12px; border-radius: 8px;
}

/* ── Unauthenticated ── */
.pp-unauth {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  min-height: calc(100vh - 200px); gap: 20px; text-align: center;
}
.pp-unauth-title { font-size: 22px; font-weight: 700; font-family: var(--font-main); margin-bottom: 8px; }
.pp-unauth-sub { font-size: 13px; color: #848484; max-width: 320px; line-height: 1.6; font-family: var(--font-main); }
.pp-unauth-btns { display: flex; gap: 12px; flex-wrap: wrap; justify-content: center; margin-top: 8px; }
.pp-unauth-p {
  padding: 10px 24px; background: linear-gradient(90deg, #f95bad, #ff0084);
  border: none; border-radius: 4px; color: #fff;
  font-size: 13px; font-weight: 600; font-family: var(--font-main);
  cursor: pointer; text-decoration: none; display: inline-flex; align-items: center;
}
.pp-unauth-s {
  padding: 10px 24px; background: transparent; border: 1px solid #313131;
  border-radius: 4px; color: #fff;
  font-size: 13px; font-weight: 600; font-family: var(--font-main);
  cursor: pointer; text-decoration: none; display: inline-flex; align-items: center;
}
@media (max-width: 768px) {
  .pp-wrap { padding: 16px; }
  .pp-sub { flex-direction: column; }
  .pp-sub-card { flex: none; width: 100%; }
  .pp-sub-right { flex-direction: column; }
  .pp-cmp-col { width: 100%; }
  .pp-style-grid { flex-wrap: wrap; }
  .pp-style-card { flex: 1 0 calc(50% - 5px); }
}
`;

/* ═══════════════════════════════════════
   Data
═══════════════════════════════════════ */
/** Фоны карточек стиля (ключ — стиль в нижнем регистре, как в CHARACTER_STYLES). */
const STYLE_BG: Record<string, string> = {
  "realistic": "https://images.unsplash.com/photo-1544005313-94ddf0286df2?w=300&h=240&fit=crop&crop=face",
  "semi-real": "https://images.unsplash.com/photo-1531746020798-e6953c6e8e04?w=300&h=240&fit=crop&crop=face",
  "anime":     "https://images.unsplash.com/photo-1578632767115-351597cf2477?w=300&h=240&fit=crop",
  "2d":        "https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=300&h=240&fit=crop",
};

const TABS: { id: Tab; labelKey: TKey }[] = [
  { id: "subscription",  labelKey: "profile.tabSubscription"  },
  { id: "account",       labelKey: "profile.tabAccount"  },
  { id: "preferences",   labelKey: "profile.tabPreferences"   },
  { id: "chat-profiles", labelKey: "profile.tabChatProfiles" },
];

/* ═══════════════════════════════════════
   Icons
═══════════════════════════════════════ */
function IcoPerson({ size = 24, stroke = "#848484" }: { size?: number; stroke?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>
    </svg>
  );
}

function IcoLogout() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
      <polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>
    </svg>
  );
}

function IcoChevron() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
      <path d="M4 6l4 4 4-4" stroke="#848484" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}

function IcoTrash() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="3 6 5 6 21 6"/>
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
      <path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
    </svg>
  );
}

function IcoPlus() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
    </svg>
  );
}

/* ═══════════════════════════════════════
   Tabs
═══════════════════════════════════════ */
function SubscriptionTab() {
  return <SubscriptionBlock />;
}

function AccountTab() {
  const { user, refreshProfile } = useAuth();
  const { t } = useT();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [avatarUrl, setAvatarUrl]   = useState(user?.avatarUrl ?? "");
  const [nickname, setNickname]     = useState(user?.nickname ?? "");
  const [bio, setBio]               = useState(user?.aboutMe ?? "");
  const [socialLinks, setSocialLinks] = useState<string[]>(() =>
    user?.socialLinks?.map((l) => l.url) ?? []);
  const [showPwdForm, setShowPwdForm] = useState(false);
  const [currentPwd, setCurrentPwd] = useState("");
  const [newPwd, setNewPwd]         = useState("");
  const [msg, setMsg]   = useState<{ text: string; ok: boolean } | null>(null);
  const [pwdMsg, setPwdMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [savingPwd, setSavingPwd] = useState(false);
  const [nicknameAvailable, setNicknameAvailable] = useState<boolean | null>(null);
  const [checkingNickname, setCheckingNickname] = useState(false);
  const nicknameCheckRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function handleNicknameChange(value: string) {
    setNickname(value);
    setNicknameAvailable(null);
    if (nicknameCheckRef.current) clearTimeout(nicknameCheckRef.current);
    if (!value || value === user?.nickname) return;
    setCheckingNickname(true);
    nicknameCheckRef.current = setTimeout(async () => {
      try {
        const res = await users.checkNickname(value);
        setNicknameAvailable(res.available);
      } catch {}
      setCheckingNickname(false);
    }, 500);
  }

  async function handleSave() {
    if (nickname && nickname !== user?.nickname && nicknameAvailable === false) {
      setMsg({ text: t("profile.nicknameTaken"), ok: false });
      return;
    }
    setSaving(true); setMsg(null);
    try {
      await users.updateProfile({ nickname: nickname || undefined, avatarUrl: avatarUrl || undefined, aboutMe: bio });
      const nonEmpty = socialLinks.filter((u) => u.trim());
      await Promise.all(nonEmpty.map((url) => {
        const p = detectProvider(url);
        return users.upsertSocialLink(p, url);
      }));
      const originalProviders = new Set(user?.socialLinks?.map((l) => l.provider) ?? []);
      const currentProviders = new Set(nonEmpty.map((url) => detectProvider(url)));
      const removedProviders = [...originalProviders].filter((p) => !currentProviders.has(p));
      await Promise.all(removedProviders.map((p) => users.deleteSocialLink(p)));
      await refreshProfile();
      setMsg({ text: t("profile.savedSuccess"), ok: true });
    } catch (err: any) {
      const msg = err?.message || t("profile.failedSave");
      setMsg({ text: msg.includes("taken") ? t("profile.nicknameTaken") : msg, ok: false });
    }
    finally { setSaving(false); }
  }

  async function handleChangePwd() {
    if (!currentPwd || !newPwd) { setPwdMsg({ text: t("profile.fillBothFields"), ok: false }); return; }
    setSavingPwd(true); setPwdMsg(null);
    try {
      await users.changePassword(currentPwd, newPwd);
      setPwdMsg({ text: t("profile.passwordChanged"), ok: true });
      setCurrentPwd(""); setNewPwd(""); setShowPwdForm(false);
    } catch { setPwdMsg({ text: t("profile.incorrectPassword"), ok: false }); }
    finally { setSavingPwd(false); }
  }

  function detectProvider(url: string): string {
    if (url.includes("instagram.com")) return "instagram";
    if (url.includes("tiktok.com")) return "tiktok";
    if (url.includes("twitter.com") || url.includes("x.com")) return "twitter";
    if (url.includes("vk.com")) return "vk";
    if (url.includes("facebook.com")) return "facebook";
    return "other";
  }

  return (
    <div>
      <div className="pp-acc-grid">
        {/* ── Left column ── */}
        <div className="pp-acc-col">
          {/* Profile picture */}
          <div className="pp-field">
            <span className="pp-lbl"><span className="pp-lbl-left">{t("profile.profilePicture")}</span></span>
            <div className="pp-avatar-row">
              <div className="pp-avatar-box">
                {avatarUrl
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img src={resizedMediaUrl(avatarUrl, { w: 256 }) ?? avatarUrl} alt="avatar" decoding="async" />
                  : <div className="pp-avatar-ph"><IcoPerson size={40} stroke="#848484" /></div>}
                <div className="pp-avatar-fade" />
              </div>
              <div className="pp-avatar-right">
                <div className="pp-avatar-btns">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      if (file.size > 10 * 1024 * 1024) { alert(t("profile.fileUnder10")); return; }
                      const reader = new FileReader();
                      reader.onload = (ev) => {
                        const src = ev.target?.result as string;
                        if (!src) return;
                        // Compress: resize to max 400×400 and encode as JPEG 0.7
                        const img = new Image();
                        img.onload = () => {
                          const MAX = 400;
                          const scale = Math.min(1, MAX / Math.max(img.width, img.height));
                          const w = Math.round(img.width * scale);
                          const h = Math.round(img.height * scale);
                          const canvas = document.createElement("canvas");
                          canvas.width = w; canvas.height = h;
                          canvas.getContext("2d")!.drawImage(img, 0, 0, w, h);
                          setAvatarUrl(canvas.toDataURL("image/jpeg", 0.7));
                        };
                        img.src = src;
                      };
                      reader.readAsDataURL(file);
                      e.target.value = "";
                    }}
                  />
                  <button className="pp-btn-sm" onClick={() => fileInputRef.current?.click()}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
                    {t("profile.replacePicture")}
                  </button>
                  <button className="pp-btn-sm" onClick={() => setAvatarUrl("")}>{t("profile.remove")}</button>
                </div>
                <div className="pp-helper">
                  <span>{t("profile.pictureHelper")}</span>
                </div>
              </div>
            </div>
          </div>

          {/* E-mail */}
          <div className="pp-field">
            <div className="pp-lbl">
              <span className="pp-lbl-left">{t("profile.email")}</span>
              <span className="pp-verified" style={{ fontSize: 10, padding: "2px 8px" }}>{t("profile.verified")}</span>
            </div>
            <div style={{ position: "relative" }}>
              <input className="pp-input" type="text" value={user?.email ?? ""} disabled style={{ paddingRight: 36 }} />
              <svg style={{ position: "absolute", right: 12, top: "50%", transform: "translateY(-50%)" }} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#C1F0AA" strokeWidth="2"><circle cx="12" cy="12" r="10"/><polyline points="16.24 7.76 10 14 7.76 11.76"/></svg>
            </div>
          </div>

          {/* Password */}
          <div className="pp-field">
            <div className="pp-lbl">
              <span className="pp-lbl-left">{t("profile.password")}</span>
              <button className="pp-pwd-link" onClick={() => setShowPwdForm((v) => !v)}>
                {showPwdForm ? t("common.cancel") : t("profile.changePassword")}
              </button>
            </div>
            {!showPwdForm
              ? <input className="pp-input" type="password" value="●●●●●●●●●●" disabled />
              : <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <input className="pp-input" type="password" placeholder={t("profile.currentPassword")} value={currentPwd} onChange={e => setCurrentPwd(e.target.value)} />
                  <input className="pp-input" type="password" placeholder={t("profile.newPasswordPlaceholder")} value={newPwd} onChange={e => setNewPwd(e.target.value)} />
                  <button className="pp-save-btn" style={{ alignSelf: "flex-start" }} onClick={handleChangePwd} disabled={savingPwd}>
                    {savingPwd ? t("profile.saving") : t("profile.confirm")}
                  </button>
                  {pwdMsg && <span className={`pp-feedback ${pwdMsg.ok ? "ok" : "err"}`}>{pwdMsg.text}</span>}
                </div>
            }
          </div>

          {/* Social media links */}
          <div className="pp-field">
            <span className="pp-lbl"><span className="pp-lbl-left">{t("profile.socialLinks")}</span></span>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {socialLinks.map((url, i) => (
                <div className="pp-social-row" key={i}>
                  <input className="pp-input" type="text" value={url} placeholder="https://"
                    onChange={e => { const a = [...socialLinks]; a[i] = e.target.value; setSocialLinks(a); }} />
                  <button className="pp-social-del" onClick={() => setSocialLinks(socialLinks.filter((_, j) => j !== i))}>
                    <IcoTrash />
                  </button>
                </div>
              ))}
              <button className="pp-add-more" onClick={() => setSocialLinks([...socialLinks, ""])}>
                <IcoPlus /> {t("profile.addMore")}
              </button>
            </div>
          </div>

          {/* Delete account */}
          <button className="pp-delete-acc" onClick={() => alert(t("profile.deleteAccountAlert"))}>
            <IcoTrash /> {t("profile.deleteAccount")}
          </button>
        </div>

        {/* ── Right column ── */}
        <div className="pp-acc-col">
          <div className="pp-field">
            <span className="pp-lbl">
              <span>{t("profile.nickname")}</span>
              {checkingNickname && <span style={{ fontSize: 10, color: "#848484" }}>{t("profile.checking")}</span>}
              {!checkingNickname && nicknameAvailable === true && nickname !== user?.nickname && (
                <span style={{ fontSize: 10, color: "#c1f0aa", display: "inline-flex", alignItems: "center", gap: 3 }}><Icon name="check" size={10} strokeWidth={2.4} />{t("profile.available")}</span>
              )}
              {!checkingNickname && nicknameAvailable === false && (
                <span style={{ fontSize: 10, color: "#f95bad", display: "inline-flex", alignItems: "center", gap: 3 }}><Icon name="x" size={10} strokeWidth={2.4} />{t("profile.taken")}</span>
              )}
            </span>
            <input
              className="pp-input"
              type="text"
              value={nickname}
              onChange={e => handleNicknameChange(e.target.value)}
              placeholder="your_handle"
            />
          </div>

          <div className="pp-field">
            <span className="pp-lbl"><span>{t("profile.handle")}</span></span>
            <input className="pp-input" type="text" value={nickname ? `@${nickname}` : ""} disabled placeholder="@handle" />
          </div>

          <div className="pp-field">
            <span className="pp-lbl"><span>{t("profile.aboutMe")}</span></span>
            <textarea className="pp-textarea" value={bio} onChange={e => setBio(e.target.value)} placeholder={t("profile.aboutPlaceholder")} />
          </div>
        </div>

        {/* ── Bottom bar ── */}
        <div className="pp-acc-bottom">
          {msg && <span className={`pp-feedback ${msg.ok ? "ok" : "err"}`} style={{ marginRight: "auto", alignSelf: "center" }}>{msg.text}</span>}
          <button className="pp-cancel-btn" onClick={() => { setNickname(user?.nickname ?? ""); setAvatarUrl(user?.avatarUrl ?? ""); setBio(user?.aboutMe ?? ""); setNicknameAvailable(null); }}>{t("common.cancel")}</button>
          <button className="pp-save-btn" onClick={handleSave} disabled={saving}>{saving ? t("profile.saving") : t("profile.saveChanges")}</button>
        </div>
      </div>
    </div>
  );
}

/**
 * Предпочтения: сохраняются в профиль (PATCH /users/me { preferences }) и
 * применяются как фильтры по умолчанию на главной и в галерее, стиль — ещё и
 * в мастере создания персонажа. «Тип контента» — тот же переключатель
 * SFW/NSFW, что в верхнем меню.
 */
function PreferencesTab() {
  const { t, lang } = useT();
  const { user, refreshProfile } = useAuth();
  const { mode, setMode, canToggle } = useContentMode();
  const initial = (user?.preferences ?? {}) as UserPreferences;
  const [style, setStyle] = useState<string>(initial.style ?? "");
  const [age, setAge] = useState<string>(initial.ageRange ?? "");
  const [activeTags, setActiveTags] = useState<string[]>(initial.tags ?? []);
  const [filterGroups, setFilterGroups] = useState<CharacterFacetGroup[]>([]);
  const [status, setStatus] = useState<"" | "saving" | "saved" | "error">("");
  const dirty = useRef(false);

  useEffect(() => {
    characters.getFilters().then(setFilterGroups).catch(() => {});
  }, [mode]);

  // Автосохранение с задержкой после любого изменения.
  useEffect(() => {
    if (!dirty.current) return;
    setStatus("saving");
    const timer = setTimeout(() => {
      users.updateProfile({
        preferences: {
          ...(style ? { style } : {}),
          ...(age ? { ageRange: age as UserPreferences["ageRange"] } : {}),
          tags: activeTags,
        },
      })
        .then(() => refreshProfile())
        .then(() => setStatus("saved"))
        .catch(() => setStatus("error"));
    }, 600);
    return () => clearTimeout(timer);
  }, [style, age, activeTags, refreshProfile]);

  const change = <T,>(set: (v: T) => void) => (v: T) => { dirty.current = true; set(v); };

  function toggleTag(tag: string) {
    dirty.current = true;
    setActiveTags((prev) => prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag]);
  }

  const tagSections = characterFilterSections(filterGroups, t, lang);

  const drops = [
    {
      label: t("profile.ageRange"), val: age, set: change(setAge),
      opts: [{ v: "", l: t("profile.ageAny") }, ...AGE_RANGES.map((a) => ({ v: a, l: a }))],
    },
    {
      label: t("profile.contentType"), val: mode, set: (v: string) => setMode(v === "sfw" ? "sfw" : "nsfw"),
      opts: canToggle
        ? [{ v: "nsfw", l: t("profile.contentNsfw") }, { v: "sfw", l: t("profile.contentSfw") }]
        : [{ v: "sfw", l: t("profile.contentSfw") }],
    },
  ];

  return (
    <div className="pp-pref">
      <div className="pp-section">
        <span className="pp-section-lbl">
          {t("profile.graphicStyle")}
          <span className="pp-pref-status">
            {status === "saving" ? t("profile.prefSaving") : status === "saved" ? t("profile.prefSaved") : status === "error" ? t("profile.prefError") : ""}
          </span>
        </span>
        <div className="pp-style-grid">
          {CHARACTER_STYLES.map((cs) => {
            const value = cs.value.toLowerCase();
            const active = style === value;
            return (
              <div
                key={value}
                className={`pp-style-card${active ? " pp-active" : ""}`}
                onClick={() => change(setStyle)(active ? "" : value)}
              >
                {stylePreview({ name: value }) ? (
                  <video
                    className="pp-style-bg"
                    src={stylePreview({ name: value })!.video}
                    poster={stylePreview({ name: value })!.poster}
                    style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "center top" }}
                    autoPlay muted loop playsInline preload="auto" aria-hidden="true"
                  />
                ) : (
                  <div className="pp-style-bg" style={{ backgroundImage: `url(${STYLE_BG[value] ?? ""})` }} />
                )}
                {!active && <div className="pp-style-overlay" />}
                <span className="pp-style-name">{t(cs.labelKey)}</span>
              </div>
            );
          })}
        </div>
        <span className="pp-pref-hint">{t("profile.prefHint")}</span>
      </div>

      <div className="pp-section">
        <span className="pp-section-lbl">{t("profile.preferences")}</span>
        <div className="pp-drops">
          {drops.map((d) => (
            <div key={d.label} className="pp-drop-row">
              <div className="pp-drop-left">
                <span className="pp-drop-lbl">{d.label}</span>
                <span className="pp-drop-val">&nbsp;{d.opts.find((o) => o.v === d.val)?.l ?? d.val}</span>
              </div>
              <IcoChevron />
              <select className="pp-drop-sel" value={d.val} onChange={(e) => d.set(e.target.value)}>
                {d.opts.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
              </select>
            </div>
          ))}
        </div>
      </div>

      {(tagSections.length > 0 || activeTags.length > 0) && (
        <div className="pp-section">
          <span className="pp-section-lbl">{t("profile.prefTags")}</span>
          {/* Те же разделы, что в каталоге; ранее выбранные теги видны, даже если их нет в текущем режиме. */}
          <FilterGroups
            sections={tagSections}
            isSelected={(v) => activeTags.includes(v)}
            onToggle={toggleTag}
            onReset={() => { dirty.current = true; setActiveTags([]); }}
            extraSelected={extraSelectedFilters(activeTags, tagSections, lang)}
          />
        </div>
      )}
    </div>
  );
}

function ChatProfilesTab() {
  const { t } = useT();
  const [profiles, setProfiles] = useState<ChatProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    chatProfiles.list()
      .then(setProfiles)
      .catch(() => setMsg({ text: t("profile.loadProfilesFailed"), ok: false }))
      .finally(() => setLoading(false));
  }, []);

  function openCreate() {
    setEditingId(null); setName(""); setDescription(""); setMsg(null); setShowForm(true);
  }
  function openEdit(p: ChatProfile) {
    setEditingId(p.id); setName(p.name); setDescription(p.description);
    setMsg(null); setOpenMenu(null); setShowForm(true);
  }
  function closeForm() {
    setShowForm(false); setEditingId(null); setName(""); setDescription("");
  }

  async function handleSave() {
    if (!name.trim() || !description.trim()) {
      setMsg({ text: t("profile.fillBothFieldsChat"), ok: false });
      return;
    }
    setSaving(true); setMsg(null);
    try {
      if (editingId) {
        const updated = await chatProfiles.update(editingId, { name: name.trim(), description: description.trim() });
        setProfiles((prev) => prev.map((p) => (p.id === editingId ? updated : p)));
      } else {
        const created = await chatProfiles.create({ name: name.trim(), description: description.trim() });
        setProfiles((prev) => [created, ...prev]);
      }
      closeForm();
    } catch (err: any) {
      setMsg({ text: err?.message || t("profile.saveProfileFailed"), ok: false });
    }
    setSaving(false);
  }

  async function handleDelete(id: string) {
    setOpenMenu(null);
    if (!confirm(t("profile.deleteChatProfileConfirm"))) return;
    const prev = profiles;
    setProfiles((p) => p.filter((x) => x.id !== id));
    try {
      await chatProfiles.remove(id);
    } catch {
      setProfiles(prev);
      setMsg({ text: t("profile.deleteProfileFailed"), ok: false });
    }
  }

  if (loading) return <div className="pp-chats"><div className="pp-chat-bio">{t("common.loading")}</div></div>;

  return (
    <div className="pp-chats">
      {profiles.map((p) => (
        <div className="pp-chat-card" key={p.id}>
          <div className="pp-chat-ava"><IcoPerson size={20} stroke="#848484" /></div>
          <div className="pp-chat-info">
            <div className="pp-chat-name">{p.name}</div>
            <div className="pp-chat-bio">{p.description}</div>
          </div>
          <div style={{ position: "relative", alignSelf: "center" }}>
            <button className="pp-chat-btn" onClick={() => setOpenMenu(openMenu === p.id ? null : p.id)}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                <circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>
              </svg>
            </button>
            {openMenu === p.id && (
              <div className="pp-chat-menu">
                <button onClick={() => openEdit(p)}>{t("chat.edit")}</button>
                <button className="pp-chat-menu-del" onClick={() => handleDelete(p.id)}>{t("common.delete")}</button>
              </div>
            )}
          </div>
        </div>
      ))}

      {showForm && (
        <div className="pp-chat-form">
          <input
            className="pp-input"
            type="text"
            placeholder={t("profile.namePlaceholder")}
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <textarea
            className="pp-textarea"
            placeholder={t("profile.descPlaceholder")}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          {msg && <span className={`pp-feedback ${msg.ok ? "ok" : "err"}`}>{msg.text}</span>}
          <div style={{ display: "flex", gap: 8 }}>
            <button className="pp-save-btn" onClick={handleSave} disabled={saving}>
              {saving ? t("profile.saving") : editingId ? t("profile.saveChanges") : t("common.save")}
            </button>
            <button className="pp-cancel-btn" onClick={closeForm}>{t("common.cancel")}</button>
          </div>
        </div>
      )}

      {!showForm && (
        <button className="pp-chat-create" onClick={openCreate}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/>
            <line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/>
          </svg>
          {t("profile.createNew")}
        </button>
      )}
    </div>
  );
}

/* ═══════════════════════════════════════
   Unauthenticated
═══════════════════════════════════════ */
function UnauthContent() {
  const { t } = useT();
  return (
    <div className="pp-unauth">
      <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="#313131" strokeWidth="1.5" strokeLinecap="round">
        <rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>
      </svg>
      <div>
        <div className="pp-unauth-title">{t("profile.notLoggedIn")}</div>
        <div className="pp-unauth-sub">{t("profile.notLoggedInSub")}</div>
      </div>
      <div className="pp-unauth-btns">
        <Link href="/login" className="pp-unauth-p">{t("auth.signInBtn")}</Link>
        <Link href="/register" className="pp-unauth-s">{t("auth.createAccountBtn")}</Link>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════
   ProfileContent (authenticated)
═══════════════════════════════════════ */
function ProfileContent() {
  const { user } = useAuth();
  const { t } = useT();
  const [activeTab, setActiveTab] = useState<Tab>("subscription");
  const isAdmin = user?.role === "admin";
  const isModerator = user?.role === "moderator";

  const displayName = user?.nickname ?? user?.email?.split("@")[0] ?? t("profile.userFallback");
  const handle = `@${user?.nickname ?? (user?.email ?? "user").split("@")[0]}`;

  return (
    <>
      {/* Admin link */}
      {(isAdmin || isModerator) && (
        <Link href={isAdmin ? "/admin" : "/admin/moderation"} className="pp-admin-link">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-2.82 1.18V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-2.82-1.18l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
          {isAdmin ? t("profile.adminPanel") : t("profile.moderation")}
        </Link>
      )}

      {/* Hero header */}
      <div className="pp-hero">
        <div className="pp-hero-ava-wrap">
          <div className="pp-hero-ava">
            {user?.avatarUrl
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={resizedMediaUrl(user.avatarUrl, { w: 96 }) ?? user.avatarUrl} alt="avatar" decoding="async" />
              : <IcoPerson size={28} stroke="#848484" />}
          </div>
          <div className="pp-hero-badge" onClick={() => document.querySelector<HTMLButtonElement>(".pp-btn-replace")?.click()}>
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
              <line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>
            </svg>
          </div>
        </div>
        <div className="pp-hero-info">
          <div className="pp-hero-name">{displayName}</div>
          <div className="pp-hero-handle">{handle}</div>
        </div>
      </div>

      {/* Tabs */}
      <div className="pp-tabs">
        {TABS.map((tab) => (
          <div key={tab.id} className={`pp-tab${activeTab === tab.id ? " pp-tab-active" : ""}`} onClick={() => setActiveTab(tab.id)}>
            <span className="pp-tab-label">{t(tab.labelKey)}</span>
            <div className="pp-tab-line" />
          </div>
        ))}
      </div>

      {activeTab === "subscription"  && <SubscriptionTab />}
      {activeTab === "account"       && <AccountTab />}
      {activeTab === "preferences"   && <PreferencesTab />}
      {activeTab === "chat-profiles" && <ChatProfilesTab />}
    </>
  );
}

/* ═══════════════════════════════════════
   Page
═══════════════════════════════════════ */
export default function ProfilePage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  if (loading) return null;
  if (!user) { router.push("/login"); return null; }
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="pp-wrap">
        {/* key: поля форм заполняются при монтировании — при смене аккаунта форму пересоздаём */}
        <ProfileContent key={user.id} />
      </div>
    </>
  );
}
