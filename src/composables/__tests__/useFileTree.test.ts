import { describe, it, expect, vi, beforeEach } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
const watchMock = vi.fn();
const unwatchMock = vi.fn();
vi.mock("@tauri-apps/plugin-fs", () => ({
  watch: (...args: unknown[]) => watchMock(...args),
}));

import { useFileTree } from "../useFileTree";
import { settings, loadSettings } from "../settings";
import type { DirListing, DriveInfo } from "../../types";

const drives: DriveInfo[] = [{ path: "C:\\", name: "C:" }];
const rootListing: DirListing = {
  folders: [{ path: "C:\\Users", name: "Users" }],
  files: [],
};
const usersListing: DirListing = {
  folders: [],
  files: [{ path: "C:\\Users\\pic.jpg", kind: "image", name: "pic.jpg", mtime: 1, size: 0 }],
};
const gamesListing: DirListing = {
  folders: [],
  files: [{ path: "C:\\Games\\v.mp4", kind: "video", name: "v.mp4", mtime: 2, size: 0 }],
};

function wire() {
  watchMock.mockImplementation(() => Promise.resolve(() => {}));
  invokeMock.mockImplementation((cmd: string, args?: { path?: string }) => {
    if (cmd === "list_drives") return Promise.resolve(drives);
    if (cmd === "read_dir_entries") {
      if (args?.path === "C:\\") return Promise.resolve(rootListing);
      if (args?.path === "C:\\Users") return Promise.resolve(usersListing);
      if (args?.path === "C:\\Games") return Promise.resolve(gamesListing);
    }
    return Promise.reject(`unexpected ${cmd} ${args?.path}`);
  });
}

describe("useFileTree", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    localStorage.clear();
    loadSettings();
    wire();
  });

  it("init loads drives as closed roots", async () => {
    const tree = useFileTree(() => {});
    await tree.init();
    expect(tree.rows.value).toHaveLength(1);
    expect(tree.rows.value[0]).toMatchObject({
      path: "C:\\",
      kind: "drive",
      depth: 0,
      open: false,
    });
  });

  it("toggle expands lazily and flattens children with depth", async () => {
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.toggle("C:\\");
    expect(tree.rows.value.map((r) => r.path)).toEqual(["C:\\", "C:\\Users"]);
    expect(tree.rows.value[1].depth).toBe(1);
    await tree.toggle("C:\\Users");
    expect(tree.rows.value.map((r) => r.path)).toEqual([
      "C:\\",
      "C:\\Users",
      "C:\\Users\\pic.jpg",
    ]);
    await tree.toggle("C:\\"); // collapse hides descendants
    expect(tree.rows.value).toHaveLength(1);
  });

  it("files follow the sort order, folders stay a-z", async () => {
    // the backend lists folders a-z and files newest first
    const mixed: DirListing = {
      folders: [
        { path: "C:\\alpha", name: "alpha" },
        { path: "C:\\Beta", name: "Beta" },
      ],
      files: [
        { path: "C:\\b.jpg", kind: "image", name: "b.jpg", mtime: 2, size: 0 },
        { path: "C:\\a.jpg", kind: "image", name: "a.jpg", mtime: 1, size: 0 },
      ],
    };
    invokeMock.mockImplementation((cmd: string, args?: { path?: string }) =>
      cmd === "list_drives"
        ? Promise.resolve(drives)
        : args?.path === "C:\\"
          ? Promise.resolve(mixed)
          : Promise.resolve({ folders: [], files: [] }),
    );
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.toggle("C:\\");
    const names = () => tree.rows.value.slice(1).map((r) => r.name);
    expect(settings.general.sortBy).toBe("az");
    expect(names()).toEqual(["alpha", "Beta", "a.jpg", "b.jpg"]);
    settings.general.sortBy = "recent";
    expect(names()).toEqual(["alpha", "Beta", "b.jpg", "a.jpg"]);
  });

  it("file rows open the file and reflect selection", async () => {
    const opened: string[] = [];
    const tree = useFileTree((p) => opened.push(p));
    await tree.init();
    await tree.toggle("C:\\");
    await tree.toggle("C:\\Users");
    const file = tree.rows.value[2];
    expect(file.kind).toBe("file");
    tree.setCurrent("C:\\Users\\pic.jpg");
    expect(tree.rows.value[2].selected).toBe(true);
  });

  it("reveal expands the ancestor chain of a file", async () => {
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.reveal("C:\\Users\\pic.jpg");
    expect(tree.rows.value.map((r) => r.path)).toEqual([
      "C:\\",
      "C:\\Users",
      "C:\\Users\\pic.jpg",
    ]);
  });

  it("pins persist to localStorage and carry counts", async () => {
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.addPin("C:\\Users", "Users");
    expect(tree.pins.value).toEqual([{ path: "C:\\Users", name: "Users", count: 1 }]);
    expect(tree.isPinned("C:\\Users")).toBe(true);
    const tree2 = useFileTree(() => {});
    await tree2.init();
    expect(tree2.pins.value[0].path).toBe("C:\\Users");
    tree2.removePin("C:\\Users");
    expect(tree2.pins.value).toHaveLength(0);
  });

  it("pinClick collapses the tree and opens the chain down to the pinned folder", async () => {
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.addPin("C:\\Users", "Users");
    await tree.pinClick(tree.pins.value[0]);
    expect(tree.rows.value).toEqual([
      expect.objectContaining({ path: "C:\\", kind: "drive", depth: 0, open: true }),
      expect.objectContaining({ path: "C:\\Users", kind: "folder", depth: 1, open: true }),
      expect.objectContaining({ path: "C:\\Users\\pic.jpg", kind: "file", depth: 2 }),
    ]);
    expect(tree.pins.value[0].count).toBe(1);
    // reclicking the open pin closes the whole tree, drive included
    expect(await tree.pinClick(tree.pins.value[0])).toBe(false);
    expect(tree.rows.value).toEqual([expect.objectContaining({ path: "C:\\", open: false })]);
    expect(await tree.pinClick(tree.pins.value[0])).toBe(true);
    expect(tree.rows.value.map((r) => r.path)).toEqual(["C:\\", "C:\\Users", "C:\\Users\\pic.jpg"]);
  });

  it("closing a folder closes everything open inside it", async () => {
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.revealDir("C:\\Users");
    await tree.toggle("C:\\"); // close the drive
    expect(tree.rows.value.map((r) => r.path)).toEqual(["C:\\"]);
    await tree.toggle("C:\\"); // reopen: Users is closed now
    expect(tree.rows.value.map((r) => r.path)).toEqual(["C:\\", "C:\\Users"]);
    expect(tree.rows.value[1].open).toBe(false);
  });

  it("switching pins closes what the previous pin opened", async () => {
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.addPin("C:\\Users", "Users");
    await tree.addPin("C:\\Games", "Games");
    await tree.pinClick(tree.pins.value[0]);
    await tree.pinClick(tree.pins.value[1]);
    expect(tree.rows.value.map((r) => r.path)).toEqual(["C:\\", "C:\\Users"]);
    expect(tree.rows.value[1].open).toBe(false);
  });

  it("passes the show-hidden setting when reading folders and pin counts", async () => {
    settings.general.showHidden = true;
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.toggle("C:\\");
    expect(invokeMock).toHaveBeenCalledWith("read_dir_entries", { path: "C:\\", showHidden: true });
    await tree.addPin("C:\\Games", "Games");
    expect(invokeMock).toHaveBeenCalledWith("read_dir_entries", { path: "C:\\Games", showHidden: true });
  });
});

describe("movePin", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    localStorage.clear();
    wire();
  });

  async function threePins() {
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.addPin("C:\\Users", "Users");
    await tree.addPin("C:\\Games", "Games");
    await tree.addPin("C:\\", "C:");
    return tree;
  }

  it("moves a pin down to an insertion slot and persists", async () => {
    const tree = await threePins();
    tree.movePin(0, 3); // drop after the last row
    expect(tree.pins.value.map((p) => p.name)).toEqual(["Games", "C:", "Users"]);
    const tree2 = useFileTree(() => {});
    await tree2.init();
    expect(tree2.pins.value.map((p) => p.name)).toEqual(["Games", "C:", "Users"]);
  });

  it("moves a pin up", async () => {
    const tree = await threePins();
    tree.movePin(2, 0);
    expect(tree.pins.value.map((p) => p.name)).toEqual(["C:", "Users", "Games"]);
  });

  it("dropping on either side of the dragged row is a no-op", async () => {
    const tree = await threePins();
    tree.movePin(1, 1);
    tree.movePin(1, 2);
    expect(tree.pins.value.map((p) => p.name)).toEqual(["Users", "Games", "C:"]);
  });
});

describe("live updates", () => {
  // callbacks registered through the fs watcher, keyed by watched dir
  const watchers = new Map<string, () => void>();
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const reads = (path: string) =>
    invokeMock.mock.calls.filter((c) => c[0] === "read_dir_entries" && c[1]?.path === path)
      .length;

  beforeEach(() => {
    invokeMock.mockReset();
    localStorage.clear();
    wire();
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
  });

  it("re-expanding a collapsed folder reads it from disk again", async () => {
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.toggle("C:\\");
    await tree.toggle("C:\\");
    await tree.toggle("C:\\");
    expect(reads("C:\\")).toBe(2);
  });

  it("an expanded folder is watched until it collapses", async () => {
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.toggle("C:\\");
    expect(watchMock).toHaveBeenCalledWith(
      "C:\\",
      expect.any(Function),
      expect.objectContaining({ recursive: false }),
    );
    await tree.toggle("C:\\");
    await flush();
    expect(unwatchMock).toHaveBeenCalledWith("C:\\");
  });

  it("pinned folders stay watched while collapsed", async () => {
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.addPin("C:\\Users", "Users");
    await flush();
    expect(watchers.has("C:\\Users")).toBe(true);
    tree.removePin("C:\\Users");
    await flush();
    expect(unwatchMock).toHaveBeenCalledWith("C:\\Users");
  });

  it("a change in a watched folder re-reads it", async () => {
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.toggle("C:\\");
    expect(tree.rows.value.map((r) => r.path)).toEqual(["C:\\", "C:\\Users"]);
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "read_dir_entries"
        ? Promise.resolve({ folders: [{ path: "C:\\Games", name: "Games" }], files: [] })
        : Promise.reject("unexpected"),
    );
    watchers.get("C:\\")!();
    await flush();
    expect(tree.rows.value.map((r) => r.path)).toEqual(["C:\\", "C:\\Games"]);
  });

  it("resync re-reads every watched folder", async () => {
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.toggle("C:\\");
    await tree.addPin("C:\\Users", "Users");
    const root = reads("C:\\");
    const users = reads("C:\\Users");
    await tree.resync();
    expect(reads("C:\\")).toBe(root + 1);
    expect(reads("C:\\Users")).toBe(users + 1);
  });

  it("revealDir expands the folder itself and its ancestors without selecting anything", async () => {
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.revealDir("C:\\Users");
    expect(tree.rows.value.map((r) => r.path)).toEqual(["C:\\", "C:\\Users", "C:\\Users\\pic.jpg"]);
    expect(tree.rows.value[1].open).toBe(true);
    expect(tree.rows.value.some((r) => r.selected)).toBe(false);
  });
  describe("shared view state", () => {
    const setup = async () => {
      const tree = useFileTree(() => {});
      await tree.init();
      return tree;
    };
    const watchedPaths = () => watchMock.mock.calls.map((c) => c[0]);

    it("setView watches the folder even when it is collapsed", async () => {
      unwatchMock.mockReset();
      watchMock.mockImplementation(() => Promise.resolve(unwatchMock));
      const tree = await setup();
      await tree.setView("C:\\Users");
      expect(tree.viewDir.value).toBe("C:\\Users");
      expect(tree.listing("C:\\Users")).toEqual(usersListing);
      await tree.toggle("C:\\Users"); // open
      await tree.toggle("C:\\Users"); // closed again
      await Promise.resolve();
      expect(watchedPaths()).toContain("C:\\Users");
      expect(unwatchMock).not.toHaveBeenCalled();
    });

    it("setView on an unreadable folder gives an empty listing and marks it missing", async () => {
      const tree = await setup();
      await expect(tree.setView("C:\\Gone")).resolves.toBeUndefined();
      expect(tree.listing("C:\\Gone")).toEqual({ folders: [], files: [] });
      expect(tree.isMissing("C:\\Gone")).toBe(true);
      await tree.setView("C:\\Users");
      expect(tree.isMissing("C:\\Users")).toBe(false);
    });

    // C:\Back fails to read until the test brings it back
    function flakyBack() {
      let back = false;
      invokeMock.mockImplementation((cmd: string, args?: { path?: string }) => {
        if (cmd === "list_drives") return Promise.resolve(drives);
        if (args?.path === "C:\\") return Promise.resolve({ folders: [{ path: "C:\\Back", name: "Back" }], files: [] });
        if (args?.path === "C:\\Back") return back ? Promise.resolve(usersListing) : Promise.reject("gone");
        return Promise.resolve({ folders: [], files: [] });
      });
      return () => (back = true);
    }

    it("setView re-reads a missing folder once it is back", async () => {
      const restore = flakyBack();
      const tree = await setup();
      await tree.setView("C:\\Back");
      expect(tree.isMissing("C:\\Back")).toBe(true);
      restore();
      await tree.setView("C:\\Back");
      expect(tree.isMissing("C:\\Back")).toBe(false);
      expect(tree.listing("C:\\Back")).toEqual(usersListing);
    });

    it("navigateTo re-reads a missing folder once it is back", async () => {
      const restore = flakyBack();
      const tree = await setup();
      await tree.navigateTo("C:\\Back", null);
      expect(tree.isMissing("C:\\Back")).toBe(true);
      restore();
      await tree.navigateTo("C:\\Back", "C:\\Back");
      expect(tree.isMissing("C:\\Back")).toBe(false);
      expect(tree.listing("C:\\Back")).toEqual(usersListing);
    });

    it("exposes the drive roots", async () => {
      const tree = await setup();
      expect(tree.roots.value).toEqual(drives);
    });

    it("refresh re-reads the viewed folder even when it is collapsed", async () => {
      const tree = await setup();
      await tree.setView("C:\\Users");
      invokeMock.mockClear();
      await tree.refresh("C:\\Users");
      expect(invokeMock).toHaveBeenCalledWith("read_dir_entries", expect.objectContaining({ path: "C:\\Users" }));
    });

    it("navigateTo closes the folders the move left", async () => {
      invokeMock.mockImplementation((cmd: string, args?: { path?: string }) => {
        if (cmd === "list_drives") return Promise.resolve(drives);
        const lists: Record<string, DirListing> = {
          "C:\\": { folders: [{ path: "C:\\a", name: "a" }, { path: "C:\\x", name: "x" }], files: [] },
          "C:\\a": { folders: [{ path: "C:\\a\\b", name: "b" }], files: [] },
          "C:\\a\\b": { folders: [], files: [] },
          "C:\\x": { folders: [], files: [] },
        };
        return lists[args?.path ?? ""] ? Promise.resolve(lists[args!.path!]) : Promise.reject("nope");
      });
      const tree = await setup();
      await tree.navigateTo("C:\\a\\b", null);
      await tree.navigateTo("C:\\x", "C:\\a\\b");
      const byPath = Object.fromEntries(tree.rows.value.map((r) => [r.path, r]));
      expect(byPath["C:\\a"].open).toBe(false);
      expect(byPath["C:\\x"].open).toBe(true);
      expect(tree.viewDir.value).toBe("C:\\x");

      // a folder opened by hand elsewhere stays open
      await tree.navigateTo("C:\\a", "C:\\x");
      await tree.toggle("C:\\a\\b");
      await tree.navigateTo("C:\\x", "C:\\a");
      expect(tree.rows.value.find((r) => r.path === "C:\\a")?.open).toBe(false);
    });

    // C:\s reads only when the test releases it; everything else reads at once
    function slowS() {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      invokeMock.mockImplementation((cmd: string, args?: { path?: string }) => {
        if (cmd === "list_drives") return Promise.resolve(drives);
        if (args?.path === "C:\\") {
          return Promise.resolve({
            folders: ["a", "s"].map((n) => ({ path: `C:\\${n}`, name: n })),
            files: [],
          });
        }
        if (args?.path === "C:\\s") return gate.then(() => ({ folders: [], files: [] }));
        return Promise.resolve({ folders: [], files: [] });
      });
      return release;
    }

    it("a newer navigateTo wins over an older one still reading", async () => {
      const release = slowS();
      const tree = await setup();
      await tree.navigateTo("C:\\a", null);
      const stale = tree.navigateTo("C:\\s", "C:\\a");
      await tree.navigateTo("C:\\a", "C:\\s");
      release();
      await stale;
      const open = (p: string) => tree.rows.value.find((r) => r.path === p)?.open;
      expect(tree.viewDir.value).toBe("C:\\a");
      expect(open("C:\\a")).toBe(true);
      expect(open("C:\\s")).toBe(false);
    });

    it("setView(null) wins over an older navigateTo still reading", async () => {
      const release = slowS();
      const tree = await setup();
      await tree.toggle("C:\\"); // so the s row is listed
      const stale = tree.navigateTo("C:\\s", null);
      await tree.setView(null);
      release();
      await stale;
      expect(tree.viewDir.value).toBeNull();
      expect(tree.rows.value.find((r) => r.path === "C:\\s")?.open).toBe(false);
    });

    it("navigateTo keeps folders opened elsewhere by hand", async () => {
      invokeMock.mockImplementation((cmd: string, args?: { path?: string }) => {
        if (cmd === "list_drives") return Promise.resolve(drives);
        const lists: Record<string, DirListing> = {
          "C:\\": {
            folders: ["a", "x", "y"].map((n) => ({ path: `C:\\${n}`, name: n })),
            files: [],
          },
        };
        return Promise.resolve(lists[args?.path ?? ""] ?? { folders: [], files: [] });
      });
      const tree = await setup();
      await tree.revealDir("C:\\a");
      await tree.toggle("C:\\y");
      await tree.navigateTo("C:\\x", "C:\\a");
      const open = (p: string) => tree.rows.value.find((r) => r.path === p)?.open;
      expect(open("C:\\y")).toBe(true);
      expect(open("C:\\a")).toBe(false);
      expect(open("C:\\x")).toBe(true);
    });

    it("the viewed folder's row is selected when no file is current", async () => {
      const tree = await setup();
      await tree.revealDir("C:\\Users");
      await tree.setView("C:\\Users");
      const sel = () => tree.rows.value.filter((r) => r.selected).map((r) => r.path);
      expect(sel()).toEqual(["C:\\Users"]);
      tree.setCurrent("C:\\Users\\pic.jpg");
      expect(sel()).toEqual(["C:\\Users\\pic.jpg"]);
    });

    it("clicking the pin you are already in keeps it open", async () => {
      const tree = await setup();
      await tree.addPin("C:\\Users", "Users");
      const pin = tree.pins.value[0];
      await tree.setView(pin.path);
      expect(await tree.pinClick(pin)).toBe(true);
      expect(await tree.pinClick(pin)).toBe(true);
      expect(tree.rows.value.map((r) => r.path)).toEqual(["C:\\", "C:\\Users", "C:\\Users\\pic.jpg"]);
    });
  });
});
