import type { Metadata } from "next";
import { getLiveCurrent, getLiveHistory } from "../../lib/serverApi";
import LiveWindow from "./LiveWindow";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Live stream — VirtFlirt",
  description: "Watch an AI character live and chat with her on air.",
};

/** Прямой эфир: снимок статуса и чата с сервера, дальше страницу ведёт WebSocket. */
export default async function LivePage() {
  const [current, history] = await Promise.all([getLiveCurrent(), getLiveHistory()]);
  // Читаем в рантайме: NEXT_PUBLIC_* запеклась бы в образ при сборке.
  return <LiveWindow initial={current} initialHistory={history} wsUrl={process.env.LIVE_WS_URL || null} />;
}
