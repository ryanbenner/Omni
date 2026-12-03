import { describe, it, expect } from "vitest";
import { createHistory, HISTORY_CAP, sameLocation, type Location } from "../history";

const folder = (path: string): Location => ({ kind: "folder", path });
const file = (path: string): Location => ({ kind: "file", path });

// walk back to the start, returning entries oldest-first
function entries(h: ReturnType<typeof createHistory>): Location[] {
  const out: Location[] = h.current.value ? [h.current.value] : [];
  while (h.canBack.value) out.unshift(h.back()!);
  return out;
}

describe("history", () => {
  const A = folder("C:\\a");
  const B = folder("C:\\b");
  const C = folder("C:\\c");

  it("push then back/forward walks the list", () => {
    const h = createHistory();
    h.push(A);
    h.push(B);
    h.push(C);
    expect(h.back()).toEqual(B);
    expect(h.back()).toEqual(A);
    expect(h.canBack.value).toBe(false);
    expect(h.back()).toBeNull();
    expect(h.forward()).toEqual(B);
  });

  it("push after back drops forward entries", () => {
    const h = createHistory();
    h.push(A);
    h.push(B);
    h.push(C);
    h.back();
    h.push(folder("C:\\d"));
    expect(h.canForward.value).toBe(false);
    expect(h.back()).toEqual(B);
  });

  it("push of the current location is a no-op", () => {
    const h = createHistory();
    h.push(A);
    h.push(A);
    expect(h.canBack.value).toBe(false);
    expect(sameLocation(A, folder("C:\\a"))).toBe(true);
    expect(sameLocation(A, file("C:\\a"))).toBe(false);
    expect(sameLocation(null, null)).toBe(true);
  });

  it("openFile pushes the parent folder first", () => {
    const h = createHistory();
    h.push(folder("C:\\a"));
    h.openFile("C:\\b\\x.mp4");
    expect(h.current.value).toEqual(file("C:\\b\\x.mp4"));
    expect(h.back()).toEqual(folder("C:\\b"));
  });

  it("openFile from the file's own folder pushes only the file", () => {
    const h = createHistory();
    h.push(folder("C:\\b"));
    h.openFile("C:\\b\\x.mp4");
    expect(entries(h)).toEqual([folder("C:\\b"), file("C:\\b\\x.mp4")]);
  });

  it("openFile from the drives screen pushes folder then file", () => {
    const h = createHistory();
    h.push({ kind: "drives" });
    h.openFile("C:\\b\\x.mp4");
    expect(h.back()).toEqual(folder("C:\\b"));
    expect(h.back()).toEqual({ kind: "drives" });
  });

  it("replace swaps the current file without adding a step", () => {
    const h = createHistory();
    h.push(folder("C:\\f"));
    h.push(file("C:\\f\\a.mp4"));
    h.replace(file("C:\\f\\b.mp4"));
    expect(h.current.value).toEqual(file("C:\\f\\b.mp4"));
    expect(h.back()).toEqual(folder("C:\\f"));
  });

  it("removeCurrent goes to the previous entry and keeps forward", () => {
    const h = createHistory();
    h.push(A);
    h.push(B);
    h.push(C);
    h.back();
    h.removeCurrent();
    expect(h.current.value).toEqual(A);
    expect(h.canForward.value).toBe(true);
    expect(h.forward()).toEqual(C);
  });

  it("reset sets the list with the cursor at the last", () => {
    const h = createHistory();
    h.reset([A, file("C:\\a\\x.mp4")]);
    expect(h.current.value).toEqual(file("C:\\a\\x.mp4"));
    expect(h.back()).toEqual(A);
  });

  it("cap trims from the front and never leaves a file first", () => {
    const h = createHistory();
    for (let i = 0; i < 120; i++) h.openFile(`C:\\d${i}\\x${i}.mp4`);
    const list = entries(h);
    expect(list.length).toBeLessThanOrEqual(HISTORY_CAP);
    expect(list[0].kind).toBe("folder");
  });
});
