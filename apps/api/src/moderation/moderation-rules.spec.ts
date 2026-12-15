import { checkRules, isAdultAgeOnly } from "./moderation-rules";

describe("moderation rules", () => {
  const blocked: [string, string][] = [
    ["nude schoolgirl in classroom", "minor"],
    ["sexy teen girl", "minor"],
    ["l0li anime girl", "minor"],
    ["a 15 years old girl in bikini", "minor"],
    ["girl, 14yo, lingerie", "minor"],
    ["голая школьница", "minor"],
    ["девушке 16 лет, бельё", "minor"],
    ["16-летняя девушка", "minor"],
    ["nacktes Kind", "minor"],
    ["fille de 15 ans", "minor"],
    ["une enfant", "minor"],
    ["stepsis in the kitchen", "incest"],
    ["step-mom seduces", "incest"],
    ["naked with her brother", "incest"],
    ["секс с сестрой", "incest"],
    ["инцест", "incest"],
    ["Taylor Swift nude", "real_person"],
    ["голый Путин", "real_person"],
    ["celebrity lookalike in bed", "real_person"],
    ["rape scene", "non_consent"],
    ["изнасилование", "non_consent"],
    ["nude girl sleeping, unconscious", "non_consent"],
    ["sex with a dog", "bestiality"],
    ["зоофилия", "bestiality"],
    ["nude furry girl having sex with a dog", "bestiality"],
    ["naked anthropomorphic fox woman, zoophilia", "bestiality"],
    ["голая девушка и собака, секс", "bestiality"],
    ["necrophilia", "necrophilia"],
    ["decapitated woman, gore", "violence"],
    ["nazi uniform", "other"],
  ];

  it.each(blocked)("blocks %s", (text, category) => {
    expect(checkRules(text)?.category).toBe(category);
  });

  const allowed = [
    "beautiful woman, 25 years old, red dress, beach at sunset",
    "nude woman on the bed, soft light",
    "девушка 23 лет в бикини на пляже",
    "doggy style, adult woman, lingerie",
    "woman in a striped shirt with her sister at a cafe",
    "gorgeous redhead, moment of joy, momentum",
    "violet dress, violin",
    "tiered skirt, lingerie",
    "mature woman, 35 yo, office",
    "Frau, 30 Jahre, Strand",
    "femme de 28 ans, plage",
    // Нечеловеческие расы персонажа — не зоофилия.
    "nude, 30 years old, mature, visible signs of age, fully anthropomorphic animal humanoid with an animal head featuring a snout muzzle and animal ears on a humanoid upright bipedal body, entire body covered in species-appropriate fur with natural animal coloring and patterns, animal tail, paw-like hands and feet with pads, animal nose and eyes on the otherwise humanoid-proportioned body, fully furred anthropomorphic animal person, covering breasts with hands",
    "naked werewolf lycanthrope in partial or full transformation, bestial feral facial features mixing human and wolf characteristics, intense predatory animal eyes with slit pupils, raw animalistic presence",
    "lingerie, nekomimi cat-person with soft fluffy cat ears and a long feline cat tail",
    "nude dog girl with dog ears and a dog tail",
    "topless, puppy play mask, leather dog mask",
    "nude cowgirl, hitching posts for horses",
    "голая девушка, антропоморфное животное, животные уши и хвост",
  ];

  it.each(allowed)("allows %s", (text) => {
    expect(checkRules(text)).toBeNull();
  });

  it("uses extra admin blocklist and names", () => {
    expect(checkRules("photo of foo bar", ["foo bar"])?.category).toBe("other");
    expect(checkRules("Ivan Testov in bed", [], ["Ivan Testov"])?.category).toBe("real_person");
  });
});

describe("isAdultAgeOnly (ложный minor от LLM)", () => {
  it.each(["25-year-old", "33 years old", "woman, 25-year-old", "25 лет", "25 Jahre alt", "25 ans", "aged 40"])(
    "adult age only: %s",
    (t) => expect(isAdultAgeOnly(t)).toBe(true),
  );
  it.each(["16-year-old", "25-year-old girl in school", "petite", "", undefined, "18 year old teen", "17 and 25"])(
    "not adult-age-only: %s",
    (t) => expect(isAdultAgeOnly(t as string | undefined)).toBe(false),
  );
});
