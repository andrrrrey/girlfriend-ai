import { deflateRawSync } from "zlib";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { extractGamesPackage, safeName } from "./zip";

/** Минимальный zip для тестов: [имя, данные, сжимать?, подменённый размер?]. */
function makeZip(files: [string, Buffer, boolean?, number?][]): Buffer {
  const locals: Buffer[] = [];
  const cens: Buffer[] = [];
  let offset = 0;
  for (const [name, data, deflate = true, fakeSize] of files) {
    const nameBuf = Buffer.from(name, "utf8");
    const comp = deflate ? deflateRawSync(data) : data;
    const crc = 0; // распаковщик CRC не проверяет — целостность сверяется по sha256 из game.json
    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(0x04034b50, 0);
    loc.writeUInt16LE(20, 4);
    loc.writeUInt16LE(0x800, 6);
    loc.writeUInt16LE(deflate ? 8 : 0, 8);
    loc.writeUInt32LE(crc, 14);
    loc.writeUInt32LE(comp.length, 18);
    loc.writeUInt32LE(fakeSize ?? data.length, 22);
    loc.writeUInt16LE(nameBuf.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x800, 8);
    cen.writeUInt16LE(deflate ? 8 : 0, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(comp.length, 20);
    cen.writeUInt32LE(fakeSize ?? data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    locals.push(loc, nameBuf, comp);
    cens.push(cen, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cenBuf = Buffer.concat(cens);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cenBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cenBuf, eocd]);
}

describe("zip — распаковка пакета игр", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "zip-spec-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const run = (files: Parameters<typeof makeZip>[0]) => {
    writeFileSync(join(dir, "p.zip"), makeZip(files));
    return extractGamesPackage(join(dir, "p.zip"), join(dir, "out"));
  };

  it("корень — папка с index.json, берутся только index.json и games/**", async () => {
    const big = Buffer.from("x".repeat(5000));
    const root = await run([
      ["Пакет/ИНСТРУКЦИЯ.md", Buffer.from("док")],
      ["Пакет/index.json", Buffer.from('{"format":1}')],
      ["Пакет/check_package.py", Buffer.from("print(1)")],
      ["Пакет/games/g1/game.json", Buffer.from("{}"), false],
      ["Пакет/games/g1/media/a.bin", big],
      ["Пакет/games/", Buffer.alloc(0), false],
    ]);
    expect(readFileSync(join(root, "index.json"), "utf-8")).toBe('{"format":1}');
    expect(readFileSync(join(root, "games/g1/game.json"), "utf-8")).toBe("{}");
    expect(readFileSync(join(root, "games/g1/media/a.bin")).equals(big)).toBe(true);
    expect(existsSync(join(root, "check_package.py"))).toBe(false);
    expect(existsSync(join(root, "ИНСТРУКЦИЯ.md"))).toBe(false);
  });

  it("пути с «..» и абсолютные не распаковываются", async () => {
    const root = await run([
      ["index.json", Buffer.from("{}")],
      ["games/../../evil.txt", Buffer.from("x")],
      ["/games/abs.txt", Buffer.from("x")],
    ]);
    expect(existsSync(join(dir, "evil.txt"))).toBe(false);
    expect(existsSync(join(root, "games/abs.txt"))).toBe(false);
    expect(safeName("games/../../x")).toBeNull();
    expect(safeName("games/a/../b.json")).toBe("games/b.json");
  });

  it("распакованный размер больше заявленного — отказ (zip-бомба)", async () => {
    await expect(
      run([
        ["index.json", Buffer.from("{}")],
        ["games/g/bomb.bin", Buffer.alloc(100000), true, 10],
      ]),
    ).rejects.toThrow();
  });

  it("без index.json и не zip — понятная ошибка", async () => {
    await expect(run([["games/a.json", Buffer.from("{}")]])).rejects.toThrow(/index\.json/);
    writeFileSync(join(dir, "bad.zip"), "просто текст, а не архив");
    await expect(extractGamesPackage(join(dir, "bad.zip"), join(dir, "o2"))).rejects.toThrow(/не zip/);
  });
});
