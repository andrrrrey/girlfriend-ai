import { buildFacetGroups, characterFacets, matchesFacets, type FacetRow } from "./character-facets";

const row = (id: string, personality: Record<string, unknown>, tags: string[] = []): FacetRow => ({ id, personality, tags });

const ann = row("1", { bodyType: "type_petite", ethnicity: "Caucasian", hobbies: ["Yoga", "gaming"], hairColor: "black", orientation: "bisexual" }, ["type_petite", "yoga", "bold"]);
const eva = row("2", { bodyType: "Petite", ethnicity: "black", hobbies: ["chess"], kinks: ["latex"], orientation: "heterosexual" }, ["petite"]);

describe("character facets", () => {
  it("раскладывает поля по группам и сводит синонимы", () => {
    const groups = buildFacetGroups([ann, eva]);
    const get = (g: string) => groups.find((x) => x.group === g)?.options;
    expect(get("body")).toEqual([{ value: "petite", count: 2 }]);
    expect(get("ethnicity")).toEqual([{ value: "african", count: 1 }, { value: "european", count: 1 }]);
    expect(get("hair")).toEqual([{ value: "black", count: 1 }]);
    expect(get("other")).toEqual([{ value: "bold", count: 1 }]);
  });

  it("не отдаёт исключённые группы", () => {
    expect(buildFacetGroups([eva], ["kink"]).some((g) => g.group === "kink")).toBe(false);
  });

  it("ИЛИ внутри группы, И между группами", () => {
    expect(matchesFacets(ann, ["hobby:yoga", "hobby:chess"])).toBe(true);
    expect(matchesFacets(ann, ["hobby:yoga", "ethnicity:african"])).toBe(false);
    expect(matchesFacets(eva, ["body:petite", "ethnicity:african"])).toBe(true);
  });

  it("цвет волос не путается с расой", () => {
    expect(matchesFacets(ann, ["ethnicity:african"])).toBe(false);
    expect(matchesFacets(ann, ["hair:black"])).toBe(true);
  });

  it("старые теги без группы работают как раньше (любой из)", () => {
    expect(matchesFacets(ann, ["bold", "unknown"])).toBe(true);
    expect(matchesFacets(eva, ["bold"])).toBe(false);
  });

  it("персонаж без personality не падает", () => {
    expect(characterFacets({ id: "3", tags: null, personality: null }).size).toBe(0);
  });
});
