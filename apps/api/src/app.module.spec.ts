/**
 * Приложение собирается целиком: у каждого провайдера есть все зависимости.
 * Без этой проверки забытый provider в модуле виден только при запуске — API
 * падает на старте, хотя типы и остальные тесты в порядке.
 */
process.env.DATABASE_URL ??= "postgresql://test:test@127.0.0.1:1/test";
process.env.REDIS_URL ??= "redis://127.0.0.1:1";
process.env.JWT_SECRET ??= "test-secret-test-secret-test-secret-1234";

// Соединения с Redis и очередь не нужны: проверяется только сборка модулей.
jest.mock("ioredis", () => {
  const { EventEmitter } = jest.requireActual("events");
  class FakeRedis extends EventEmitter {
    status = "ready";
    options = {};
    duplicate() { return new FakeRedis(); }
    defineCommand() {}
    connect() { return Promise.resolve(); }
    info() { return Promise.resolve("redis_version:7.0.0"); }
    quit() { return Promise.resolve("OK"); }
    disconnect() {}
  }
  return { __esModule: true, default: FakeRedis, Redis: FakeRedis };
});

jest.mock("bullmq", () => {
  class Fake { on() { return this; } add() { return Promise.resolve({}); } close() { return Promise.resolve(); } }
  return { __esModule: true, Queue: Fake, Worker: Fake, QueueEvents: Fake };
});

import { Test } from "@nestjs/testing";
import { AppModule } from "./app.module";

it("все модули API собираются", async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  expect(moduleRef).toBeDefined();
}, 30_000);
