import { describe, it, expect } from "vitest";
import { ancestorDirs, parentDir, displayLabel, joinPath, tileLabel } from "../pathUtils";

describe("ancestorDirs", () => {
  it("walks windows paths from the drive root", () => {
    expect(ancestorDirs("C:\\Users\\ryan\\Videos\\clip.mp4")).toEqual([
      "C:\\",
      "C:\\Users",
      "C:\\Users\\ryan",
      "C:\\Users\\ryan\\Videos",
    ]);
  });

  it("walks unix paths from root", () => {
    expect(ancestorDirs("/Users/ben/Pictures/a.jpg")).toEqual([
      "/",
      "/Users",
      "/Users/ben",
      "/Users/ben/Pictures",
    ]);
  });
});

describe("parentDir", () => {
  it("returns the containing directory", () => {
    expect(parentDir("C:\\Users\\ryan\\clip.mp4")).toBe("C:\\Users\\ryan");
    expect(parentDir("/a/b/c.png")).toBe("/a/b");
  });
});

describe("displayLabel", () => {
  it("strips the game prefix before shadowplay-style dates on files", () => {
    expect(displayLabel("Valorant 2026.08.28 - 14.32.11.mp4", true)).toBe(
      "2026.08.28 - 14.32.11.mp4",
    );
  });
  it("leaves folders and non-dated names alone", () => {
    expect(displayLabel("Valorant", false)).toBe("Valorant");
    expect(displayLabel("bladerunner.jpg", true)).toBe("bladerunner.jpg");
  });
});

describe("joinPath", () => {
  it("adds a separator only when the folder lacks one", () => {
    expect(joinPath("C:\\Pics", "a.jpg")).toBe("C:\\Pics\\a.jpg");
    expect(joinPath("C:\\", "a.jpg")).toBe("C:\\a.jpg");
    expect(joinPath("/home/x", "a.jpg")).toBe("/home/x/a.jpg");
    expect(joinPath("/", "a.jpg")).toBe("/a.jpg");
  });
});

describe("tileLabel", () => {
  it("drops the folder name prefix and keeps nvidia's .DVR.mp4 as the extension", () => {
    expect(tileLabel("Rocket League 2026.10.04 - 21.22.07.DVR.mp4", "Rocket League")).toEqual({
      stem: "2026.10.04 - 21.22.07",
      ext: ".DVR.mp4",
    });
  });
  it("splits a plain name at its last dot", () => {
    expect(tileLabel("clip.mp4", "Rocket League")).toEqual({ stem: "clip", ext: ".mp4" });
  });
  it("keeps the name when dropping the prefix would leave nothing", () => {
    expect(tileLabel("Rocket League.mp4", "Rocket League")).toEqual({ stem: "Rocket League", ext: ".mp4" });
  });
  it("matches the prefix without regard to case", () => {
    expect(tileLabel("rocket league 2026.10.04.mp4", "Rocket League")).toEqual({ stem: "2026.10.04", ext: ".mp4" });
  });
});
