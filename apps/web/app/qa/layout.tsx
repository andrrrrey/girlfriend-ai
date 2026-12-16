import type { Metadata } from "next";

// Страница для тестеров по секретной ссылке — не индексировать.
export const metadata: Metadata = {
  title: "Чек-лист тестирования",
  robots: { index: false, follow: false },
};

export default function QaLayout({ children }: { children: React.ReactNode }) {
  return children;
}
