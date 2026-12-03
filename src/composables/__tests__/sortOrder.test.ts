import { describe, it, expect } from "vitest";
import { sortFiles, sortFolders } from "../sortOrder";

const file = (name: string, mtime = 0) => ({ path: `/d/${name}`, name, mtime });
const folder = (name: string) => ({ path: `/d/${name}`, name });
const names = (xs: { name: string }[]) => xs.map((x) => x.name);

describe("sortFiles", () => {
  it("a-z ignores case and reads numbers as numbers", () => {
    expect(names(sortFiles([file("Clip 10"), file("clip 2"), file("B")], "az"))).toEqual(["B", "clip 2", "Clip 10"]);
  });

  it("most recent is newest first, with equal dates falling back to a-z", () => {
    expect(names(sortFiles([file("a", 1), file("b", 3), file("c", 2)], "recent"))).toEqual(["b", "c", "a"]);
    expect(names(sortFiles([file("z", 5), file("m", 5)], "recent"))).toEqual(["m", "z"]);
  });

  it("returns a new array and leaves the input alone", () => {
    const input = [file("b"), file("a")];
    const out = sortFiles(input, "az");
    expect(out).not.toBe(input);
    expect(names(input)).toEqual(["b", "a"]);
  });
});

describe("sortFolders", () => {
  const dates: Record<string, number | null> = { "/d/A": 5, "/d/B": null, "/d/C": 9, "/d/D": null };
  const latest = (p: string) => dates[p] ?? null;

  it("most recent puts the newest-dated first and undated after, a-z among them", () => {
    const input = [folder("D"), folder("B"), folder("A"), folder("C")];
    expect(names(sortFolders(input, "recent", latest))).toEqual(["C", "A", "B", "D"]);
  });

  it("a-z ignores dates and leaves the input alone", () => {
    const input = [folder("C"), folder("a"), folder("B")];
    expect(names(sortFolders(input, "az", latest))).toEqual(["a", "B", "C"]);
    expect(names(input)).toEqual(["C", "a", "B"]);
  });
});
