import { moderationFreeText, type GenerationSpec } from "./generation-spec";

describe("moderationFreeText", () => {
  const base: GenerationSpec = { kind: "image" };

  it("каталожные опции не попадают в LLM-модерацию", () => {
    expect(
      moderationFreeText({
        ...base,
        character: { age: 25, eyeColor: "Blue", gender: "Female" },
        pose: { facialExpressions: ["Ahegao"], poses: ["Prone bone"] },
        scene: { timeOfDay: ["Night"] },
        camera: { lighting: ["Golden Hour"] },
      }),
    ).toBe("");
  });

  it("свободный текст и props — попадают", () => {
    expect(moderationFreeText({ ...base, userText: " on a yacht ", scene: { props: "wine glass" } })).toBe("on a yacht\nwine glass");
  });

  it("длинный текст в полях без каталога считается вводом пользователя", () => {
    const sneaky = "a very long custom phrase typed into eye color";
    expect(moderationFreeText({ ...base, character: { eyeColor: sneaky } })).toBe(sneaky);
  });
});
