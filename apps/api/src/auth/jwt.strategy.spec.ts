process.env.DATABASE_URL ??= "postgresql://test:test@127.0.0.1:1/test";
process.env.REDIS_URL ??= "redis://127.0.0.1:1";
process.env.JWT_SECRET ??= "test-secret-test-secret-test-secret-1234";

import { UnauthorizedException } from "@nestjs/common";
import { JwtStrategy } from "./jwt.strategy";

const REVOKED_AT = new Date("2026-12-28T10:00:00.500Z");
const sec = (iso: string) => Date.parse(iso) / 1000;

function validate(iat: number | undefined, sessionsRevokedAt: Date | null) {
  const findUnique = jest.fn().mockResolvedValue({ id: "u1", role: "user", sessionsRevokedAt });
  return new JwtStrategy({ user: { findUnique } } as any).validate({ sub: "u1", iat } as any);
}

describe("JwtStrategy: токены после смены пароля", () => {
  it.each([
    ["выдан раньше", sec("2026-12-28T09:00:00Z")],
    ["выдан в ту же секунду", sec("2026-12-28T10:00:00Z")],
    ["без даты выдачи", undefined],
  ])("%s — не принимается", async (_name, iat) => {
    await expect(validate(iat, REVOKED_AT)).rejects.toThrow(UnauthorizedException);
  });

  it("выдан позже — принимается, дата отзыва в req.user не попадает", async () => {
    expect(await validate(sec("2026-12-28T10:00:01Z"), REVOKED_AT)).toEqual({ id: "u1", role: "user" });
  });

  it("пароль не меняли — принимается", async () => {
    expect(await validate(sec("2020-01-01T00:00:00Z"), null)).toMatchObject({ id: "u1" });
  });
});
