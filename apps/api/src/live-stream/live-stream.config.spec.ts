import { loadEnv } from "@repo/config";
import { buildLiveConfig } from "./live-stream.config";

const base = { DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x", JWT_SECRET: "s", WEB_URL: "https://site.test/" };

describe("buildLiveConfig", () => {
  it("до загрузки настроек эфир выключен, Origin берётся из WEB_URL", () => {
    const config = buildLiveConfig(loadEnv({ ...base }));
    expect(config.enabled).toBe(false);
    expect(config.ws.origins).toEqual(["https://site.test"]);
  });

  it("LIVE_WS_ORIGINS задаёт список доменов", () => {
    const config = buildLiveConfig(loadEnv({ ...base, LIVE_WS_ORIGINS: "https://a.test, https://b.test/" }));
    expect(config.ws.origins).toEqual(["https://a.test", "https://b.test"]);
  });
});
