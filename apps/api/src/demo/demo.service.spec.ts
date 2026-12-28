import { DemoService } from "./demo.service";

const setup = (messages: number, jobs = 0) => {
  const count = jest.fn(async () => messages);
  return { count, service: new DemoService({ message: { count }, aiJob: { count: async () => jobs } } as any) };
};

describe("DemoService", () => {
  it("20 бесплатных сообщений считаются на весь аккаунт, вместе с удалёнными", async () => {
    const { service, count } = setup(20);
    await expect(service.checkMessageLimit("u", "free")).rejects.toMatchObject({ response: { limitType: "messages", limit: 20 } });
    expect(count).toHaveBeenCalledWith({ where: { role: "user", chatSession: { userId: "u" } } });
    await expect(setup(19).service.checkMessageLimit("u", "free")).resolves.toBeUndefined();
    await expect(service.checkMessageLimit("u", "paid")).resolves.toBeUndefined();
  });

  it("3 картинки бесплатно, видео — только по подписке", async () => {
    await expect(setup(0, 2).service.checkImageGeneration("u", "free")).resolves.toBeUndefined();
    await expect(setup(0, 3).service.checkImageGeneration("u", "free")).rejects.toBeDefined();
    await expect(setup(0, 0).service.checkVideoGeneration("u", "free")).rejects.toBeDefined();
    await expect(setup(0, 0).service.checkVideoGeneration("u", "paid")).resolves.toBeUndefined();
  });
});
