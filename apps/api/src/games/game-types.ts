/**
 * Типы пакета игр студии квестов (format 1). Описание форматов — в ФОРМАТЫ.md пакета.
 * Здесь только то, что читает сайт; остальные поля проходят насквозь.
 */

export type Lang = "ru" | "en";

export interface Msg {
  text?: string;
  img?: string;
  act?: boolean;
  sfx?: string;
  if?: string;
  unless?: string;
}

export interface Choice {
  text: string;
  delta?: number;
  also?: Record<string, number>;
  reply?: Msg[];
  next: string;
  set?: string;
  if?: string;
  unless?: string;
  by?: Record<string, Partial<Choice>>;
  coach?: string;
  hear?: string[];
  [k: string]: unknown;
}

export interface QuestEnd {
  kind: string;
  stars: number;
  title: string;
  text?: string;
  hint?: string;
}

export interface QuestNode {
  stage?: string;
  meter?: string;
  say?: Msg[];
  choices?: Choice[];
  goto?: { meter?: string; min?: number; if?: string; next: string }[];
  roll?: string[];
  next?: string;
  end?: QuestEnd;
  [k: string]: unknown;
}

export interface Reaction {
  delta: number;
  coach: string;
  say: Record<string, Msg | string[]>;
}

export interface Quest {
  id: string;
  start: string;
  heroine: { name: string; age: number; img: string; [k: string]: unknown };
  shots: Record<string, { positive?: string; negative?: string; rating?: string }>;
  nodes: Record<string, QuestNode>;
  reactions?: Record<string, Reaction>;
  [k: string]: unknown;
}

export interface VideoSpec {
  src: string;
  once: boolean;
  poster?: string;
}

export interface PlayData {
  quest: Quest;
  lang: string;
  images: Record<string, string>;
  variants: Record<string, string[]>;
  videos: Record<string, VideoSpec>;
  audio: Record<string, Record<string, string>>;
}

export interface Chapter {
  id: string;
  title: Record<string, string>;
  free: boolean;
  nodes: string[];
}

/** game.json без списка файлов — то, что хранится в Game.manifest. */
export interface GameManifest {
  format: number;
  id: string;
  title: Record<string, string>;
  version: string;
  langs: string[];
  entry: Record<string, string>;
  rating: string;
  heroine: { id: string; name: string; age: number };
  cover: string;
  views: string[];
  chapters: Chapter[];
  nsfw_images: string[];
  stats: Record<string, unknown>;
  [k: string]: unknown;
}

export interface GameFile {
  path: string;
  bytes: number;
  sha256: string;
}
