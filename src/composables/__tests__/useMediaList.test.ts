import { describe, it, expect, vi, beforeEach } from "vitest";
import { nextTick } from "vue";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  convertFileSrc: (p: string) => `asset://${p}`,
}));
const watchMock = vi.fn();
const unwatchMock = vi.fn();
vi.mock("@tauri-apps/plugin-fs", () => ({
  watch: (...args: unknown[]) => watchMock(...args),
}));

import { useMediaList } from "../useMediaList";
import { settings, loadSettings } from "../settings";
import type { ScanResult } from "../../types";

const scanResult: ScanResult = {
  items: [
    { path: "/f/new.mp4", kind: "video", name: "new.mp4", mtime: 300, size: 0 },
    { path: "/f/mid.jpg", kind: "image", name: "mid.jpg", mtime: 200, size: 0 },
    { path: "/f/old.png", kind: "image", name: "old.png", mtime: 100, size: 0 },
  ],
  startIndex: 1,
};

describe("useMediaList", () => {
  beforeEach(() => {
    localStorage.clear();
    loadSettings();
    // these tests describe the backend's own newest-first order
    settings.general.sortBy = "recent";
    invokeMock.mockReset();
    // clone per call so tests that mutate items cannot bleed into each other
    invokeMock.mockImplementation(() => Promise.resolve(structuredClone(scanResult)));
    watchMock.mockImplementation(() => Promise.resolve(() => {}));
  });

  it("openFile scans and lands on the launched file", async () => {
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    expect(invokeMock).toHaveBeenCalledWith("scan_media", { path: "/f/mid.jpg", showHidden: false });
    expect(list.items.value).toHaveLength(3);
    expect(list.current.value?.name).toBe("mid.jpg");
  });

  it("next/prev move and clamp at the ends", async () => {
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    list.next();
    expect(list.current.value?.name).toBe("old.png");
    list.next(); // already last, clamps
    expect(list.current.value?.name).toBe("old.png");
    list.prev();
    list.prev();
    expect(list.current.value?.name).toBe("new.mp4");
    list.prev(); // already first, clamps
    expect(list.current.value?.name).toBe("new.mp4");
  });

  it("jumpTo ignores out-of-range indexes", async () => {
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    list.jumpTo(0);
    expect(list.current.value?.name).toBe("new.mp4");
    list.jumpTo(99);
    expect(list.current.value?.name).toBe("new.mp4");
    list.jumpTo(-1);
    expect(list.current.value?.name).toBe("new.mp4");
  });

  it("preloads only adjacent images, never videos", async () => {
    const created: string[] = [];
    class FakeImage {
      set src(v: string) {
        created.push(v);
      }
    }
    vi.stubGlobal("Image", FakeImage);
    const list = useMediaList();
    await list.openFile("/f/mid.jpg"); // neighbors: new.mp4 (video), old.png (image)
    await nextTick();
    expect(created).toEqual(["asset:///f/old.png"]);
    vi.unstubAllGlobals();
  });

  it("openFile surfaces scan errors", async () => {
    invokeMock.mockRejectedValue("cannot open /bad: not found");
    const list = useMediaList();
    await list.openFile("/bad");
    expect(list.error.value).toContain("cannot open");
    expect(list.items.value).toHaveLength(0);
  });

  it("removeItem drops the entry and keeps a valid current", async () => {
    const list = useMediaList();
    await list.openFile("/f/mid.jpg"); // lands on index 1 of 3
    list.removeItem("/f/mid.jpg");
    expect(list.items.value.map((i) => i.name)).toEqual(["new.mp4", "old.png"]);
    expect(list.current.value?.name).toBe("old.png"); // next file takes its place
    list.removeItem("/f/old.png");
    expect(list.current.value?.name).toBe("new.mp4"); // clamped back from the end
    list.removeItem("/f/new.mp4");
    expect(list.current.value).toBeNull();
    list.removeItem("/f/ghost.mp4"); // unknown path is a no-op
    expect(list.items.value).toHaveLength(0);
  });

  it("renameItem updates path and name in place", async () => {
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    list.renameItem("/f/mid.jpg", "/f/renamed.jpg", "renamed.jpg");
    expect(list.current.value).toMatchObject({
      path: "/f/renamed.jpg",
      name: "renamed.jpg",
    });
    list.renameItem("/f/ghost.mp4", "/f/x.mp4", "x.mp4"); // no-op
    expect(list.items.value).toHaveLength(3);
  });

  it("passes the show-hidden setting to scan_media and read_dir_entries", async () => {
    settings.general.showHidden = true;
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    expect(invokeMock).toHaveBeenCalledWith("scan_media", { path: "/f/mid.jpg", showHidden: true });
    invokeMock.mockRejectedValueOnce("gone");
    invokeMock.mockResolvedValueOnce({ folders: [], files: scanResult.items });
    await list.resync();
    expect(invokeMock).toHaveBeenCalledWith("read_dir_entries", { path: "/f", showHidden: true });
  });

  it("wraps at both ends when the setting is on", async () => {
    settings.general.wrapAround = true;
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    list.next();
    list.next();
    expect(list.current.value?.name).toBe("new.mp4");
    list.prev();
    expect(list.current.value?.name).toBe("old.png");
    expect(list.hasPrev.value).toBe(true);
    expect(list.hasNext.value).toBe(true);
  });

  it("reports prev/next from the clamped position when wrap is off", async () => {
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    expect(list.hasPrev.value).toBe(true);
    expect(list.hasNext.value).toBe(true);
    list.next();
    expect(list.hasNext.value).toBe(false);
    list.prev();
    list.prev();
    expect(list.hasPrev.value).toBe(false);
  });

  it("a single file never wraps and has no neighbors", async () => {
    settings.general.wrapAround = true;
    invokeMock.mockResolvedValue({ items: [scanResult.items[0]], startIndex: 0 });
    const list = useMediaList();
    await list.openFile("/f/new.mp4");
    list.next();
    list.prev();
    expect(list.currentIndex.value).toBe(0);
    expect(list.hasPrev.value).toBe(false);
    expect(list.hasNext.value).toBe(false);
  });

  it("removing down to one file leaves no neighbors even with wrap on", async () => {
    settings.general.wrapAround = true;
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    list.removeItem("/f/new.mp4");
    list.removeItem("/f/old.png");
    expect(list.items.value).toHaveLength(1);
    expect(list.hasPrev.value).toBe(false);
    expect(list.hasNext.value).toBe(false);
    list.next();
    expect(list.current.value?.name).toBe("mid.jpg");
  });
});

describe("useMediaList live updates", () => {
  const watchers = new Map<string, () => void>();
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const newer = { path: "/f/newer.mp4", kind: "video", name: "newer.mp4", mtime: 400, size: 0 };

  // scan_media answers openFile; read_dir_entries answers a folder re-read
  // resync rescans the open file first; scanGone makes that fail so the listing answers
  function wire(files: unknown[], scanGone = false) {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "scan_media")
        return scanGone ? Promise.reject("gone") : Promise.resolve(structuredClone(scanResult));
      if (cmd === "read_dir_entries") return Promise.resolve({ folders: [], files });
      return Promise.reject(`unexpected ${cmd}`);
    });
  }

  beforeEach(() => {
    settings.general.sortBy = "recent";
    invokeMock.mockReset();
    watchers.clear();
    watchMock.mockReset();
    unwatchMock.mockReset();
    watchMock.mockImplementation((path: string, cb: () => void) => {
      watchers.set(path, cb);
      return Promise.resolve(() => {
        watchers.delete(path);
        unwatchMock(path);
      });
    });
    wire(scanResult.items);
  });

  it("openFile watches the file's folder", async () => {
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    expect(watchMock).toHaveBeenCalledWith(
      "/f",
      expect.any(Function),
      expect.objectContaining({ recursive: false }),
    );
  });

  it("a new file in the folder joins the list without moving the current file", async () => {
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    wire([newer, ...scanResult.items], true);
    watchers.get("/f")!();
    await flush();
    expect(list.items.value.map((i) => i.name)).toEqual(["newer.mp4", "new.mp4", "mid.jpg", "old.png"]);
    expect(list.current.value?.name).toBe("mid.jpg");
  });

  it("the current file vanishing outside the app moves to its neighbor", async () => {
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    wire(scanResult.items.filter((i) => i.name !== "mid.jpg"), true);
    watchers.get("/f")!();
    await flush();
    expect(list.current.value?.name).toBe("old.png");
  });

  it("opening a file in another folder swaps the watch", async () => {
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    invokeMock.mockImplementation(() =>
      Promise.resolve({ items: [{ path: "/g/x.mp4", kind: "video", name: "x.mp4", mtime: 1, size: 0 }], startIndex: 0 }),
    );
    await list.openFile("/g/x.mp4");
    await flush();
    expect(unwatchMock).toHaveBeenCalledWith("/f");
    expect(watchers.has("/g")).toBe(true);
  });

  it("resync leaves .collage files out of the next/prev list", async () => {
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    const wall = { path: "/f/wall.collage", kind: "collage", name: "wall.collage", mtime: 250, size: 0 };
    wire([newer, wall, ...scanResult.items], true);
    await list.resync();
    expect(list.items.value.map((i) => i.name)).toEqual(["newer.mp4", "new.mp4", "mid.jpg", "old.png"]);
    expect(list.current.value?.name).toBe("mid.jpg");
    list.prev();
    list.prev();
    expect(list.current.value?.name).toBe("newer.mp4");
  });

  it("resync re-reads the current folder", async () => {
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    wire([newer, ...scanResult.items], true);
    await list.resync();
    expect(list.items.value).toHaveLength(4);
  });

  it("resync keeps a hidden open file listed even with show hidden off", async () => {
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "scan_media"
        ? Promise.resolve({ items: [scanResult.items[0], scanResult.items[1]], startIndex: 1 })
        : Promise.resolve({ folders: [], files: [scanResult.items[0]] }),
    );
    await list.resync();
    expect(invokeMock).toHaveBeenCalledWith("scan_media", { path: "/f/mid.jpg", showHidden: false });
    expect(list.current.value?.path).toBe("/f/mid.jpg");
    expect(list.items.value).toHaveLength(2);
  });

  it("resync falls back to the listing when the open file is gone", async () => {
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "scan_media"
        ? Promise.reject("gone")
        : Promise.resolve({ folders: [], files: [scanResult.items[0], scanResult.items[2]] }),
    );
    await list.resync();
    expect(list.items.value.map((i) => i.name)).toEqual(["new.mp4", "old.png"]);
    expect(list.current.value?.name).toBe("old.png");
  });
});

describe("useMediaList sort order", () => {
  const watchers = new Map<string, () => void>();
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const names = (list: ReturnType<typeof useMediaList>) => list.items.value.map((i) => i.name);

  beforeEach(() => {
    localStorage.clear();
    loadSettings();
    invokeMock.mockReset();
    // the backend answers newest first, whatever the app's order, starting at the asked-for file
    invokeMock.mockImplementation((_cmd: string, args: { path: string }) => {
      const r = structuredClone(scanResult);
      r.startIndex = r.items.findIndex((it) => it.path === args.path);
      return Promise.resolve(r);
    });
    watchers.clear();
    watchMock.mockReset();
    watchMock.mockImplementation((path: string, cb: () => void) => {
      watchers.set(path, cb);
      return Promise.resolve(() => {});
    });
  });

  it("a-z orders the list by name and still lands on the opened file", async () => {
    const list = useMediaList();
    await list.openFile("/f/old.png");
    expect(names(list)).toEqual(["mid.jpg", "new.mp4", "old.png"]);
    expect(list.current.value?.path).toBe("/f/old.png");
  });

  it("switching the order with a file open keeps that file open", async () => {
    const list = useMediaList();
    await list.openFile("/f/new.mp4");
    expect(list.currentIndex.value).toBe(1);
    settings.general.sortBy = "recent";
    await nextTick();
    expect(names(list)).toEqual(["new.mp4", "mid.jpg", "old.png"]);
    expect(list.current.value?.path).toBe("/f/new.mp4");
    expect(list.currentIndex.value).toBe(0);
  });

  it("a rename under a-z moves the file to its new place and stays on it", async () => {
    const list = useMediaList();
    await list.openFile("/f/old.png");
    list.renameItem("/f/old.png", "/f/aaa.png", "aaa.png");
    expect(names(list)).toEqual(["aaa.png", "mid.jpg", "new.mp4"]);
    expect(list.current.value?.path).toBe("/f/aaa.png");
  });

  it("a clip arriving mid-session lands in sorted place without moving the viewer", async () => {
    const list = useMediaList();
    await list.openFile("/f/mid.jpg");
    const arrived = { path: "/f/b.mp4", kind: "video", name: "b.mp4", mtime: 999, size: 0 };
    invokeMock.mockImplementation(() =>
      Promise.resolve({ items: [arrived, ...structuredClone(scanResult).items], startIndex: 2 }),
    );
    watchers.get("/f")!();
    await flush();
    expect(names(list)).toEqual(["b.mp4", "mid.jpg", "new.mp4", "old.png"]);
    expect(list.current.value?.path).toBe("/f/mid.jpg");
  });
});
