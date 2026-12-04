import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { defineComponent, h } from "vue";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...a: unknown[]) => invokeMock(...a),
  convertFileSrc: (p: string) => `asset://${p}`,
}));
vi.mock("@tauri-apps/plugin-cli", () => ({ getMatches: vi.fn(() => Promise.reject("no cli")) }));
const singleInstanceHandlers: ((e: { payload: string[] }) => void)[] = [];
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, h: (e: { payload: string[] }) => void) => {
    if (name === "single-instance") singleInstanceHandlers.push(h);
    return Promise.resolve(() => {});
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn(), message: vi.fn(), save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
const closeHandlers: ((e: { preventDefault: () => void }) => Promise<void>)[] = [];
const destroyMock = vi.fn();
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: (h: (e: { preventDefault: () => void }) => Promise<void>) => {
      closeHandlers.push(h);
      return Promise.resolve(() => {});
    },
    destroy: destroyMock,
    minimize: vi.fn(),
    toggleMaximize: vi.fn(),
    close: vi.fn(),
  }),
}));
vi.mock("@tauri-apps/plugin-fs", () => ({
  readFile: vi.fn(),
  writeFile: vi.fn(),
  rename: vi.fn(),
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
  exists: vi.fn(() => Promise.resolve(true)),
  watch: vi.fn(() => Promise.resolve(() => {})),
}));
const readCollageMock = vi.fn();
vi.mock("../../composables/collageFile", async (orig) => ({
  ...(await orig<typeof import("../../composables/collageFile")>()),
  readCollage: (...a: unknown[]) => readCollageMock(...a),
}));

// the wall's own behavior is covered in CollageWall.test.ts; here it is a
// stub that records what App asks of it
const wallSpies = { addPaths: vi.fn(), requestLeave: vi.fn(), dirty: false, lastPath: "/p/last.jpg" };
const WallStub = defineComponent({
  name: "CollageWall",
  props: ["init"],
  emits: ["exit", "status", "selected", "reveal"],
  setup(_, { expose }) {
    expose({
      addPaths: wallSpies.addPaths,
      requestLeave: wallSpies.requestLeave,
      handleAction: () => true,
      isDirty: () => wallSpies.dirty,
      lastPath: () => wallSpies.lastPath,
    });
    return () => h("div", { class: "wall-stub" });
  },
});
// __esModule so defineAsyncComponent unwraps default from the mocked namespace
vi.mock("../CollageWall.vue", () => ({ __esModule: true, default: WallStub }));

import App from "../../App.vue";
import Sidebar from "../Sidebar.vue";
import Titlebar from "../Titlebar.vue";
import Viewer from "../Viewer.vue";
import BrowseView from "../BrowseView.vue";
import { ask, message, open } from "@tauri-apps/plugin-dialog";
import { exists } from "@tauri-apps/plugin-fs";
import { getMatches } from "@tauri-apps/plugin-cli";
import { emptyDoc } from "../../composables/collageFile";
import { settings, loadSettings } from "../../composables/settings";

const scan = (path: string) => ({
  items: [{ path, kind: path.endsWith(".mp4") ? "video" : "image", name: path.slice(3), mtime: 1, size: 0 }],
  startIndex: 0,
});

async function mountApp() {
  const w = mount(App, { attachTo: document.body });
  await flushPromises();
  return w;
}
const app = (w: ReturnType<typeof mount>) =>
  w.vm as unknown as { openFile: (p: string) => Promise<void>; enterCollage: (seed: string[]) => void };

beforeEach(() => {
  invokeMock.mockReset().mockImplementation((cmd: string, args?: { path?: string }) => {
    if (cmd === "scan_media") return Promise.resolve(scan(args!.path!));
    if (cmd === "list_drives") return Promise.resolve([]);
    if (cmd === "read_dir_entries") return Promise.resolve({ folders: [], files: [] });
    if (cmd === "folder_summaries") return Promise.resolve([]);
    if (cmd === "thumbnail") return Promise.reject("no thumbnail");
    return Promise.reject(`unexpected ${cmd}`);
  });
  // jsdom has no IntersectionObserver; the grid's thumbnails are not under test here
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  readCollageMock.mockReset().mockResolvedValue(emptyDoc());
  wallSpies.addPaths.mockReset();
  wallSpies.requestLeave.mockReset().mockResolvedValue(true);
  wallSpies.dirty = false;
  closeHandlers.length = 0;
  singleInstanceHandlers.length = 0;
  destroyMock.mockReset();
  vi.mocked(message).mockReset();
  vi.mocked(ask).mockReset();
  localStorage.clear();
  vi.mocked(exists).mockImplementation(() => Promise.resolve(true));
  vi.mocked(open).mockReset();
  loadSettings();
  // most tests start on the drives screen; the launch tests pick their own mode
  settings.general.launch = "drives";
  document.body.innerHTML = "";
});

describe("App collage routing", () => {
  it("opening a .collage path shows the wall instead of the viewer", async () => {
    const w = await mountApp();
    await app(w).openFile("/p/w.collage");
    await flushPromises();
    expect(readCollageMock).toHaveBeenCalledWith("/p/w.collage");
    expect(w.find(".wall-stub").exists()).toBe(true);
    expect(invokeMock).not.toHaveBeenCalledWith("scan_media", expect.anything());
    w.unmount();
  });

  it("a bad collage file shows an error and stays out of collage mode", async () => {
    readCollageMock.mockRejectedValue(new Error("unsupported collage version 9"));
    const w = await mountApp();
    await app(w).openFile("/p/w.collage");
    await flushPromises();
    expect(w.find(".wall-stub").exists()).toBe(false);
    expect(w.find(".browse-notice").text()).toContain("unsupported collage version 9");
    w.unmount();
  });

  it("entering from the viewer seeds the wall with the open picture, and later image opens add to it", async () => {
    const w = await mountApp();
    await app(w).openFile("/p/a.jpg");
    await flushPromises();
    app(w).enterCollage(["/p/a.jpg"]);
    await flushPromises();
    const init = w.findComponent(WallStub).props("init");
    expect(init.seedPaths).toEqual(["/p/a.jpg"]);
    await app(w).openFile("/p/b.png");
    expect(wallSpies.addPaths).toHaveBeenCalledWith(["/p/b.png"]);
    w.unmount();
  });

  it("opening a video on the wall asks to leave first; a refusal stays", async () => {
    const w = await mountApp();
    app(w).enterCollage([]);
    await flushPromises();
    wallSpies.requestLeave.mockResolvedValue(false);
    await app(w).openFile("/p/v.mp4");
    await flushPromises();
    expect(wallSpies.requestLeave).toHaveBeenCalledWith(false);
    expect(w.find(".wall-stub").exists()).toBe(true);
    wallSpies.requestLeave.mockResolvedValue(true);
    await app(w).openFile("/p/v.mp4");
    await flushPromises();
    expect(w.find(".wall-stub").exists()).toBe(false);
    expect(invokeMock).toHaveBeenCalledWith("scan_media", { path: "/p/v.mp4", showHidden: false });
    w.unmount();
  });

  it("opening a pdf on the wall leaves the wall like a video does", async () => {
    const w = await mountApp();
    app(w).enterCollage([]);
    await flushPromises();
    await app(w).openFile("/p/d.pdf");
    await flushPromises();
    expect(wallSpies.requestLeave).toHaveBeenCalledWith(false);
    expect(wallSpies.addPaths).not.toHaveBeenCalled();
    expect(w.find(".wall-stub").exists()).toBe(false);
    expect(invokeMock).toHaveBeenCalledWith("scan_media", { path: "/p/d.pdf", showHidden: false });
    w.unmount();
  });

  it("closing the window with a dirty wall asks, and destroys only on yes", async () => {
    const w = await mountApp();
    app(w).enterCollage([]);
    await flushPromises();
    wallSpies.dirty = true;
    const prevent = vi.fn();
    wallSpies.requestLeave.mockResolvedValue(false);
    await closeHandlers[0]({ preventDefault: prevent });
    expect(prevent).toHaveBeenCalled();
    expect(wallSpies.requestLeave).toHaveBeenCalledWith(true);
    expect(destroyMock).not.toHaveBeenCalled();
    wallSpies.requestLeave.mockResolvedValue(true);
    await closeHandlers[0]({ preventDefault: vi.fn() });
    expect(destroyMock).toHaveBeenCalled();
    w.unmount();
  });

  it("offers to resume the last collage on the empty screen", async () => {
    localStorage.setItem("mv-last-collage", "/p/weekend.collage");
    settings.general.offerResume = true;
    const w = await mountApp();
    const btn = w.find(".resume-btn");
    expect(btn.text()).toBe("Resume weekend.collage");
    await btn.trigger("click");
    await flushPromises();
    expect(readCollageMock).toHaveBeenCalledWith("/p/weekend.collage");
    expect(w.find(".wall-stub").exists()).toBe(true);
    w.unmount();
  });

  it("the wall's exit event runs the leave gate; a refusal stays, a yes reopens the last picture", async () => {
    const w = await mountApp();
    app(w).enterCollage([]);
    await flushPromises();
    wallSpies.requestLeave.mockResolvedValue(false);
    w.findComponent(WallStub).vm.$emit("exit", "/p/last.jpg");
    await flushPromises();
    expect(wallSpies.requestLeave).toHaveBeenCalledWith(false);
    expect(w.find(".wall-stub").exists()).toBe(true);
    wallSpies.requestLeave.mockResolvedValue(true);
    w.findComponent(WallStub).vm.$emit("exit", "/p/last.jpg");
    await flushPromises();
    expect(w.find(".wall-stub").exists()).toBe(false);
    expect(invokeMock).toHaveBeenCalledWith("scan_media", { path: "/p/last.jpg", showHidden: false });
    w.unmount();
  });

  it("the c key on the wall leaves through the gate and reopens the last picture", async () => {
    const w = await mountApp();
    app(w).enterCollage([]);
    await flushPromises();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "c" }));
    await flushPromises();
    expect(wallSpies.requestLeave).toHaveBeenCalledWith(false);
    expect(w.find(".wall-stub").exists()).toBe(false);
    expect(invokeMock).toHaveBeenCalledWith("scan_media", { path: "/p/last.jpg", showHidden: false });
    w.unmount();
  });

  it("the viewer's collage button seeds the wall with the open picture", async () => {
    const w = await mountApp();
    await app(w).openFile("/p/a.jpg");
    await flushPromises();
    await w.find(".pill-btn[data-tip='Collage mode (C)']").trigger("click");
    await flushPromises();
    expect(w.findComponent(WallStub).props("init").seedPaths).toEqual(["/p/a.jpg"]);
    w.unmount();
  });

  it("the sidebar's Collage entry seeds with the open picture, alone when nothing is open, and adds once open", async () => {
    const w = await mountApp();
    w.findComponent(Sidebar).vm.$emit("addToCollage", "/p/b.png");
    await flushPromises();
    expect(w.findComponent(WallStub).props("init").seedPaths).toEqual(["/p/b.png"]);
    w.findComponent(Sidebar).vm.$emit("addToCollage", "/p/c.png");
    expect(wallSpies.addPaths).toHaveBeenCalledWith(["/p/c.png"]);
    w.unmount();

    const w2 = await mountApp();
    await app(w2).openFile("/p/a.jpg");
    await flushPromises();
    w2.findComponent(Sidebar).vm.$emit("addToCollage", "/p/b.png");
    await flushPromises();
    expect(w2.findComponent(WallStub).props("init").seedPaths).toEqual(["/p/a.jpg", "/p/b.png"]);
    w2.unmount();
  });

  it("closing the window with a clean wall lets the close through", async () => {
    const w = await mountApp();
    app(w).enterCollage([]);
    await flushPromises();
    const prevent = vi.fn();
    await closeHandlers[0]({ preventDefault: prevent });
    expect(prevent).not.toHaveBeenCalled();
    expect(wallSpies.requestLeave).not.toHaveBeenCalled();
    expect(destroyMock).not.toHaveBeenCalled();
    w.unmount();
  });

  it("a bad collage opened over a picture reports through a dialog", async () => {
    readCollageMock.mockRejectedValue(new Error("unsupported collage version 9"));
    const w = await mountApp();
    await app(w).openFile("/p/a.jpg");
    await flushPromises();
    await app(w).openFile("/p/w.collage");
    await flushPromises();
    expect(message).toHaveBeenCalledWith(expect.stringContaining("unsupported collage version 9"), {
      title: "Couldn't open collage",
      kind: "error",
    });
    w.unmount();
  });

  it("a collage error does not outlive the next file open", async () => {
    readCollageMock.mockRejectedValue(new Error("unsupported collage version 9"));
    const w = await mountApp();
    await app(w).openFile("/p/w.collage");
    await flushPromises();
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "scan_media") return Promise.reject("scan failed");
      if (cmd === "list_drives") return Promise.resolve([]);
      if (cmd === "read_dir_entries") return Promise.resolve({ folders: [], files: [] });
      return Promise.reject(`unexpected ${cmd}`);
    });
    await app(w).openFile("/p/x.jpg");
    await flushPromises();
    expect(w.find(".browse-notice").text()).toBe("scan failed");
    w.unmount();
  });

  it("before the wall chunk mounts, a video open or the c key still leaves", async () => {
    const w = await mountApp();
    app(w).enterCollage([]);
    await app(w).openFile("/p/v.mp4");
    await flushPromises();
    expect(w.find(".wall-stub").exists()).toBe(false);
    expect(invokeMock).toHaveBeenCalledWith("scan_media", { path: "/p/v.mp4", showHidden: false });

    app(w).enterCollage([]);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "c" }));
    await flushPromises();
    expect(w.find(".wall-stub").exists()).toBe(false);
    w.unmount();
  });

  it("a bad collage opened over a dirty wall reports without asking to leave and keeps the wall", async () => {
    const w = await mountApp();
    app(w).enterCollage(["/p/a.jpg"]);
    await flushPromises();
    wallSpies.dirty = true;
    readCollageMock.mockRejectedValue(new Error("unsupported collage version 9"));
    await app(w).openFile("/p/w.collage");
    await flushPromises();
    expect(wallSpies.requestLeave).not.toHaveBeenCalled();
    expect(w.find(".wall-stub").exists()).toBe(true);
    expect(w.findComponent(WallStub).props("init").seedPaths).toEqual(["/p/a.jpg"]);
    expect(message).toHaveBeenCalledWith(expect.stringContaining("unsupported collage version 9"), {
      title: "Couldn't open collage",
      kind: "error",
    });
    w.unmount();
  });

  it("a good collage opened over the wall reads first, then gates; a refusal keeps the current wall", async () => {
    const w = await mountApp();
    app(w).enterCollage(["/p/a.jpg"]);
    await flushPromises();
    wallSpies.requestLeave.mockResolvedValue(false);
    await app(w).openFile("/p/w.collage");
    await flushPromises();
    expect(readCollageMock).toHaveBeenCalledWith("/p/w.collage");
    expect(wallSpies.requestLeave).toHaveBeenCalledWith(false);
    expect(w.findComponent(WallStub).props("init").seedPaths).toEqual(["/p/a.jpg"]);
    wallSpies.requestLeave.mockResolvedValue(true);
    await app(w).openFile("/p/w.collage");
    await flushPromises();
    expect(w.findComponent(WallStub).props("init").path).toBe("/p/w.collage");
    w.unmount();
  });

  it("on the wall, the sidebar highlights the selected item and re-reveals on request", async () => {
    const w = await mountApp();
    await app(w).openFile("/p/a.jpg");
    await flushPromises();
    app(w).enterCollage(["/p/a.jpg"]);
    await flushPromises();
    expect(w.findComponent(Sidebar).props("currentPath")).toBeNull();
    w.findComponent(WallStub).vm.$emit("selected", "/p/b.png");
    await flushPromises();
    expect(w.findComponent(Sidebar).props("currentPath")).toBe("/p/b.png");
    w.findComponent(WallStub).vm.$emit("reveal", "/p/c.png");
    await flushPromises();
    expect(w.findComponent(Sidebar).props("currentPath")).toBe("/p/c.png");
    w.findComponent(WallStub).vm.$emit("selected", null);
    await flushPromises();
    expect(w.findComponent(Sidebar).props("currentPath")).toBeNull();
    w.unmount();
  });
});

describe("App settings", () => {
  it("a file handed over by a second instance closes settings and shows the file", async () => {
    const w = await mountApp();
    await w.find(".tb-gear").trigger("click");
    expect(w.find(".settings").exists()).toBe(true);
    singleInstanceHandlers[0]({ payload: ["omni.exe", "/p/a.jpg"] });
    await flushPromises();
    expect(w.find(".settings").exists()).toBe(false);
    expect(invokeMock).toHaveBeenCalledWith("scan_media", { path: "/p/a.jpg", showHidden: false });
    w.unmount();
  });

  it("the gear opens the modal over an inert sidebar and stage, and closes it again", async () => {
    const w = await mountApp();
    expect(w.find(".settings").exists()).toBe(false);
    await w.find(".tb-gear").trigger("click");
    expect(w.find(".settings").exists()).toBe(true);
    expect(w.find(".tb-gear").classes()).toContain("active");
    expect(w.find(".sidebar").attributes("inert")).toBeDefined();
    expect(w.find(".stage").attributes("inert")).toBeDefined();
    await w.find(".tb-gear").trigger("click");
    expect(w.find(".settings").exists()).toBe(false);
    expect(w.find(".sidebar").attributes("inert")).toBeUndefined();
    expect(w.find(".stage").attributes("inert")).toBeUndefined();
    w.unmount();
  });

  it("the modal's close and Escape both close it", async () => {
    const w = await mountApp();
    await w.find(".tb-gear").trigger("click");
    await w.find(".settings-close").trigger("click");
    expect(w.find(".settings").exists()).toBe(false);
    await w.find(".tb-gear").trigger("click");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(w.find(".settings").exists()).toBe(false);
    w.unmount();
  });

  it("viewer shortcuts are ignored while settings are open", async () => {
    const w = await mountApp();
    app(w).enterCollage([]);
    await flushPromises();
    await w.find(".tb-gear").trigger("click");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "c" }));
    await flushPromises();
    expect(wallSpies.requestLeave).not.toHaveBeenCalled();
    expect(w.find(".wall-stub").exists()).toBe(true);
    w.unmount();
  });

  it("a window close with a dirty wall closes settings before asking", async () => {
    const w = await mountApp();
    app(w).enterCollage([]);
    await flushPromises();
    wallSpies.dirty = true;
    await w.find(".tb-gear").trigger("click");
    wallSpies.requestLeave.mockResolvedValue(false);
    await closeHandlers[0]({ preventDefault: vi.fn() });
    await flushPromises();
    expect(wallSpies.requestLeave).toHaveBeenCalledWith(true);
    expect(w.find(".settings").exists()).toBe(false);
    w.unmount();
  });

  it("starts with the file tree hidden when the setting says so", async () => {
    localStorage.setItem("mv-settings", JSON.stringify({ general: { sidebarAtLaunch: false } }));
    loadSettings();
    const w = await mountApp();
    expect(w.find(".sidebar").exists()).toBe(false);
    w.unmount();
  });

  it("hides the resume offer live when the setting is off", async () => {
    localStorage.setItem("mv-last-collage", "/p/weekend.collage");
    settings.general.offerResume = true;
    const w = await mountApp();
    expect(w.find(".resume-btn").exists()).toBe(true);
    settings.general.offerResume = false;
    await flushPromises();
    expect(w.find(".resume-btn").exists()).toBe(false);
    w.unmount();
  });

  it("flipping show hidden files re-reads the media list's folder", async () => {
    const w = await mountApp();
    await app(w).openFile("/p/a.jpg");
    await flushPromises();
    invokeMock.mockClear();
    settings.general.showHidden = true;
    await flushPromises();
    expect(invokeMock).toHaveBeenCalledWith("scan_media", { path: "/p/a.jpg", showHidden: true });
    w.unmount();
  });

  it("with wrap on, the viewer's arrows stay enabled at the ends", async () => {
    const base = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((cmd: string, args?: { path?: string }) => {
      if (cmd === "scan_media") {
        return Promise.resolve({
          items: [
            { path: "/p/a.jpg", kind: "image", name: "a.jpg", mtime: 2, size: 0 },
            { path: "/p/b.jpg", kind: "image", name: "b.jpg", mtime: 1, size: 0 },
          ],
          startIndex: 1,
        });
      }
      return base(cmd, args);
    });
    const w = await mountApp();
    await app(w).openFile("/p/b.jpg");
    await flushPromises();
    expect(w.find("button[title='Next file']").attributes("disabled")).toBeDefined();
    settings.general.wrapAround = true;
    await flushPromises();
    expect(w.find("button[title='Next file']").attributes("disabled")).toBeUndefined();
    expect(w.find("button[title='Previous file']").attributes("disabled")).toBeUndefined();
    w.unmount();
  });

  it("deletes the open video when the player confirms, without a native dialog", async () => {
    const base = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((cmd: string, args?: { path?: string }) =>
      cmd === "delete_file" ? Promise.resolve() : base(cmd, args),
    );
    const w = await mountApp();
    await app(w).openFile("/p/v.mp4");
    await flushPromises();
    w.findComponent(Viewer).vm.$emit("deleteFile");
    await flushPromises();
    expect(ask).not.toHaveBeenCalled();
    expect(invokeMock).toHaveBeenCalledWith("delete_file", { path: "/p/v.mp4" });
    w.unmount();
  });

  it("starts with the file tree hidden when the setting says so", async () => {
    localStorage.setItem("mv-settings", JSON.stringify({ general: { sidebarAtLaunch: false } }));
    loadSettings();
    const w = await mountApp();
    expect(w.find(".sidebar").exists()).toBe(false);
    w.unmount();
  });

  it("hides the resume offer live when the setting is off", async () => {
    localStorage.setItem("mv-last-collage", "/p/weekend.collage");
    settings.general.offerResume = true;
    const w = await mountApp();
    expect(w.find(".resume-btn").exists()).toBe(true);
    settings.general.offerResume = false;
    await flushPromises();
    expect(w.find(".resume-btn").exists()).toBe(false);
    w.unmount();
  });

  it("flipping show hidden files re-reads the media list's folder", async () => {
    const w = await mountApp();
    await app(w).openFile("/p/a.jpg");
    await flushPromises();
    invokeMock.mockClear();
    settings.general.showHidden = true;
    await flushPromises();
    expect(invokeMock).toHaveBeenCalledWith("scan_media", { path: "/p/a.jpg", showHidden: true });
    w.unmount();
  });

  it("with wrap on, the viewer's arrows stay enabled at the ends", async () => {
    const base = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((cmd: string, args?: { path?: string }) => {
      if (cmd === "scan_media") {
        return Promise.resolve({
          items: [
            { path: "/p/a.jpg", kind: "image", name: "a.jpg", mtime: 2, size: 0 },
            { path: "/p/b.jpg", kind: "image", name: "b.jpg", mtime: 1, size: 0 },
          ],
          startIndex: 1,
        });
      }
      return base(cmd, args);
    });
    const w = await mountApp();
    await app(w).openFile("/p/b.jpg");
    await flushPromises();
    expect(w.find("button[title='Next file']").attributes("disabled")).toBeDefined();
    settings.general.wrapAround = true;
    await flushPromises();
    expect(w.find("button[title='Next file']").attributes("disabled")).toBeUndefined();
    expect(w.find("button[title='Previous file']").attributes("disabled")).toBeUndefined();
    w.unmount();
  });

  it("deletes the open video without asking when confirmation is off", async () => {
    settings.general.confirmDelete = false;
    const base = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((cmd: string, args?: { path?: string }) =>
      cmd === "delete_file" ? Promise.resolve() : base(cmd, args),
    );
    const w = await mountApp();
    await app(w).openFile("/p/v.mp4");
    await flushPromises();
    w.findComponent(Viewer).vm.$emit("deleteFile");
    await flushPromises();
    expect(ask).not.toHaveBeenCalled();
    expect(invokeMock).toHaveBeenCalledWith("delete_file", { path: "/p/v.mp4" });
    w.unmount();
  });

  it("the gear asks before closing over pending edits and closes after Don't Save", async () => {
    const w = await mountApp();
    await w.find(".tb-gear").trigger("click");
    await w.findAll("[role=switch]")[2].trigger("click");
    await w.find(".tb-gear").trigger("click");
    await flushPromises();
    expect(w.find(".settings").exists()).toBe(true);
    expect(w.find(".dialog").exists()).toBe(true);
    await w.find(".dialog .btn-stay").trigger("click");
    await flushPromises();
    expect(w.find(".settings").exists()).toBe(true);
    expect(w.find(".dialog").exists()).toBe(false);
    await w.find(".tb-gear").trigger("click");
    await flushPromises();
    await w.find(".dialog .btn-revert").trigger("click");
    await flushPromises();
    expect(w.find(".settings").exists()).toBe(false);
    expect(settings.general.wrapAround).toBe(false);
    w.unmount();
  });

  it("the gear applies and closes when the prompt's Apply is chosen", async () => {
    const w = await mountApp();
    await w.find(".tb-gear").trigger("click");
    await w.findAll("[role=switch]")[2].trigger("click");
    await w.find(".tb-gear").trigger("click");
    await flushPromises();
    await w.find(".dialog .btn-apply").trigger("click");
    await flushPromises();
    expect(w.find(".settings").exists()).toBe(false);
    expect(settings.general.wrapAround).toBe(true);
    w.unmount();
  });

  it("a window close with pending edits prompts; stay keeps the window, apply closes both", async () => {
    const w = await mountApp();
    await w.find(".tb-gear").trigger("click");
    await w.findAll("[role=switch]")[2].trigger("click");
    const prevent = vi.fn();
    const first = closeHandlers[0]({ preventDefault: prevent });
    await flushPromises();
    expect(prevent).toHaveBeenCalled();
    expect(w.find(".dialog").exists()).toBe(true);
    await w.find(".dialog .btn-stay").trigger("click");
    await first;
    expect(destroyMock).not.toHaveBeenCalled();
    expect(w.find(".settings").exists()).toBe(true);
    const second = closeHandlers[0]({ preventDefault: vi.fn() });
    await flushPromises();
    await w.find(".dialog .btn-apply").trigger("click");
    await second;
    expect(settings.general.wrapAround).toBe(true);
    expect(w.find(".settings").exists()).toBe(false);
    expect(destroyMock).toHaveBeenCalled();
    w.unmount();
  });

  it("a window close with pending edits and a dirty wall asks about settings first, then the wall", async () => {
    const w = await mountApp();
    app(w).enterCollage([]);
    await flushPromises();
    wallSpies.dirty = true;
    await w.find(".tb-gear").trigger("click");
    await w.findAll("[role=switch]")[2].trigger("click");
    wallSpies.requestLeave.mockResolvedValue(false);
    const close = closeHandlers[0]({ preventDefault: vi.fn() });
    await flushPromises();
    expect(wallSpies.requestLeave).not.toHaveBeenCalled();
    await w.find(".dialog .btn-revert").trigger("click");
    await close;
    expect(wallSpies.requestLeave).toHaveBeenCalledWith(true);
    expect(destroyMock).not.toHaveBeenCalled();
    expect(w.find(".settings").exists()).toBe(false);
    expect(settings.general.wrapAround).toBe(false);
    w.unmount();
  });

  it("a window close with settings open but clean lets the close through", async () => {
    const w = await mountApp();
    await w.find(".tb-gear").trigger("click");
    const prevent = vi.fn();
    await closeHandlers[0]({ preventDefault: prevent });
    expect(prevent).not.toHaveBeenCalled();
    expect(destroyMock).not.toHaveBeenCalled();
    w.unmount();
  });

  it("while a settings prompt is up the titlebar is locked", async () => {
    const w = await mountApp();
    await w.find(".tb-gear").trigger("click");
    await w.findAll("[role=switch]")[2].trigger("click");
    expect(w.findComponent(Titlebar).props("locked")).toBe(false);
    void closeHandlers[0]({ preventDefault: vi.fn() });
    await flushPromises();
    expect(w.findComponent(Titlebar).props("locked")).toBe(true);
    const sidebarOpen = w.findComponent(Titlebar).props("sidebarOpen");
    await w.find(".tb-sidebar").trigger("click");
    expect(w.findComponent(Titlebar).props("sidebarOpen")).toBe(sidebarOpen);
    const prevent = vi.fn();
    await closeHandlers[0]({ preventDefault: prevent });
    expect(prevent).toHaveBeenCalled();
    expect(destroyMock).not.toHaveBeenCalled();
    w.unmount();
  });

  it("opening a file from another instance asks first when settings has unsaved edits", async () => {
    const w = await mountApp();
    await w.find(".tb-gear").trigger("click");
    await w.findAll("[role=switch]")[2].trigger("click");
    singleInstanceHandlers[0]({ payload: ["omni.exe", "/p/a.jpg"] });
    await flushPromises();
    expect(w.find(".dialog").exists()).toBe(true);
    expect(invokeMock).not.toHaveBeenCalledWith("scan_media", expect.anything());
    await w.find(".dialog .btn-stay").trigger("click");
    await flushPromises();
    expect(w.find(".settings").exists()).toBe(true);
    expect(invokeMock).not.toHaveBeenCalledWith("scan_media", expect.anything());
    w.unmount();
  });

  it("home from inside settings closes them and opens the home folder", async () => {
    settings.general.homeFolder = "/home/clips";
    const w = await mountApp();
    await w.findComponent(BrowseView).vm.$emit("openFolder", "/a");
    await flushPromises();
    await w.find(".tb-gear").trigger("click");
    await w.find(".tb-home").trigger("click");
    await flushPromises();
    expect(w.find(".settings").exists()).toBe(false);
    expect(w.findComponent(BrowseView).props("location")).toEqual({ kind: "folder", path: "/home/clips" });
    w.unmount();
  });

  it("home from inside settings asks first when there are unsaved edits", async () => {
    settings.general.homeFolder = "/home/clips";
    const w = await mountApp();
    await w.findComponent(BrowseView).vm.$emit("openFolder", "/a");
    await flushPromises();
    await w.find(".tb-gear").trigger("click");
    await w.findAll("[role=switch]")[2].trigger("click");
    await w.find(".tb-home").trigger("click");
    await flushPromises();
    expect(w.find(".dialog").exists()).toBe(true);
    // staying keeps settings and the folder underneath
    await w.find(".dialog .btn-stay").trigger("click");
    await flushPromises();
    expect(w.find(".settings").exists()).toBe(true);
    expect(w.findComponent(BrowseView).props("location")).toEqual({ kind: "folder", path: "/a" });
    // leaving without saving drops the edit and goes home
    await w.find(".tb-home").trigger("click");
    await flushPromises();
    await w.find(".dialog .btn-revert").trigger("click");
    await flushPromises();
    expect(w.find(".settings").exists()).toBe(false);
    expect(settings.general.wrapAround).toBe(false);
    expect(w.findComponent(BrowseView).props("location")).toEqual({ kind: "folder", path: "/home/clips" });
    w.unmount();
  });

  it("settings reopen clean after a second-instance close dropped pending edits", async () => {
    const w = await mountApp();
    await w.find(".tb-gear").trigger("click");
    await w.findAll("[role=switch]")[2].trigger("click");
    singleInstanceHandlers[0]({ payload: ["omni.exe", "/p/a.jpg"] });
    await flushPromises();
    await w.find(".dialog .btn-revert").trigger("click");
    await flushPromises();
    expect(w.find(".settings").exists()).toBe(false);
    expect(w.find(".dialog").exists()).toBe(false);
    expect(settings.general.wrapAround).toBe(false);
    await w.find(".tb-gear").trigger("click");
    expect(w.find(".page-footer").exists()).toBe(false);
    expect(w.findAll("[role=switch]")[2].attributes("aria-checked")).toBe("false");
    w.unmount();
  });
});

describe("App launch", () => {
  const readsOf = (path: string) =>
    invokeMock.mock.calls.filter((c) => c[0] === "read_dir_entries" && c[1]?.path === path).length;
  const browse = (w: ReturnType<typeof mount>) => w.findComponent(BrowseView);

  it("records the last opened picture or video", async () => {
    const w = await mountApp();
    await app(w).openFile("/p/a.jpg");
    await flushPromises();
    expect(localStorage.getItem("mv-last-file")).toBe("/p/a.jpg");
    w.unmount();
  });

  it("launch This PC shows the drives and reopens nothing", async () => {
    localStorage.setItem("mv-last-file", "/p/a.jpg");
    localStorage.setItem("mv-last-folder", "/p");
    settings.general.homeFolder = "/home/clips";
    const w = await mountApp();
    expect(invokeMock).not.toHaveBeenCalledWith("scan_media", expect.anything());
    expect(readsOf("/p")).toBe(0);
    expect(readsOf("/home/clips")).toBe(0);
    expect(browse(w).props("location")).toEqual({ kind: "drives" });
    expect(w.find(".first-run").exists()).toBe(false);
    w.unmount();
  });

  it("launch home opens the home folder grid", async () => {
    settings.general.launch = "home";
    settings.general.homeFolder = "/home/clips";
    const w = await mountApp();
    expect(readsOf("/home/clips")).toBeGreaterThan(0);
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/home/clips" });
    expect(w.find(".first-run").exists()).toBe(false);
    w.unmount();
  });

  it("launch home with no home folder shows the first-run prompt", async () => {
    settings.general.launch = "home";
    const w = await mountApp();
    const prompt = w.find(".first-run");
    expect(prompt.exists()).toBe(true);
    expect(prompt.text()).toContain("Choose a home folder");
    expect(browse(w).exists()).toBe(false);
    w.unmount();
  });

  it("choosing a folder in the prompt saves it and opens it", async () => {
    settings.general.launch = "home";
    vi.mocked(open).mockResolvedValue("D:\\Clips");
    const w = await mountApp();
    await w.find(".fr-choose").trigger("click");
    await flushPromises();
    expect(open).toHaveBeenCalledWith({ directory: true, multiple: false });
    expect(settings.general.homeFolder).toBe("D:\\Clips");
    expect(w.find(".first-run").exists()).toBe(false);
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "D:\\Clips" });
    w.unmount();
  });

  it("browse drives instead leaves the prompt for the drives", async () => {
    settings.general.launch = "home";
    const w = await mountApp();
    await w.find(".fr-drives").trigger("click");
    await flushPromises();
    expect(w.find(".first-run").exists()).toBe(false);
    expect(browse(w).props("location")).toEqual({ kind: "drives" });
    expect(settings.general.homeFolder).toBeNull();
    w.unmount();
  });

  it("a file opened from Explorer replaces the prompt", async () => {
    settings.general.launch = "home";
    const w = await mountApp();
    singleInstanceHandlers[0]({ payload: ["omni.exe", "/p/a.jpg"] });
    await flushPromises();
    expect(w.find(".first-run").exists()).toBe(false);
    expect(w.findComponent(Viewer).props("item").path).toBe("/p/a.jpg");
    w.unmount();
  });

  it("a missing home folder shows the drives with a notice", async () => {
    settings.general.launch = "home";
    settings.general.homeFolder = "/gone";
    vi.mocked(exists).mockImplementation((p) => Promise.resolve(p !== "/gone"));
    vi.mocked(open).mockResolvedValue("/new/home");
    const w = await mountApp();
    expect(readsOf("/gone")).toBe(0);
    expect(browse(w).props("location")).toEqual({ kind: "drives" });
    expect(w.find(".browse-notice").text()).toContain("Home folder not found");
    // a way to choose again sits with the notice
    await w.find(".browse-notice .fr-again").trigger("click");
    await flushPromises();
    expect(settings.general.homeFolder).toBe("/new/home");
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/new/home" });
    expect(w.find(".browse-notice").exists()).toBe(false);
    w.unmount();
  });

  it("launch file reopens the last file with its folder behind it", async () => {
    localStorage.setItem("mv-last-file", "/p/a.jpg");
    settings.general.launch = "file";
    const w = await mountApp();
    expect(invokeMock).toHaveBeenCalledWith("scan_media", { path: "/p/a.jpg", showHidden: false });
    expect(w.findComponent(Viewer).props("item").path).toBe("/p/a.jpg");
    w.findComponent(Titlebar).vm.$emit("back");
    await flushPromises();
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/p" });
    w.unmount();
  });

  it("launch file with the file gone falls back to its folder", async () => {
    localStorage.setItem("mv-last-file", "/p/gone.jpg");
    settings.general.launch = "file";
    vi.mocked(exists).mockImplementation((p) => Promise.resolve(p !== "/p/gone.jpg"));
    const w = await mountApp();
    await flushPromises();
    expect(invokeMock).not.toHaveBeenCalledWith("scan_media", expect.anything());
    expect(readsOf("/p")).toBeGreaterThan(0);
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/p" });
    w.unmount();
  });

  it("launch folder opens the last viewed folder", async () => {
    localStorage.setItem("mv-last-file", "/p/a.jpg");
    localStorage.setItem("mv-last-folder", "/q/sub");
    settings.general.launch = "folder";
    const w = await mountApp();
    await flushPromises();
    expect(invokeMock).not.toHaveBeenCalledWith("scan_media", expect.anything());
    expect(readsOf("/q/sub")).toBeGreaterThan(0);
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/q/sub" });
    w.unmount();
  });

  it("launch folder with no last folder falls back to home", async () => {
    settings.general.launch = "folder";
    settings.general.homeFolder = "/home/clips";
    const w = await mountApp();
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/home/clips" });
    w.unmount();
  });

  it("a last file whose folder is also gone falls back to the first-run prompt", async () => {
    localStorage.setItem("mv-last-file", "/gone/a.jpg");
    settings.general.launch = "file";
    vi.mocked(exists).mockResolvedValue(false);
    const w = await mountApp();
    await flushPromises();
    expect(invokeMock).not.toHaveBeenCalledWith("scan_media", expect.anything());
    expect(readsOf("/gone")).toBe(0);
    expect(w.find(".first-run").exists()).toBe(true);
    w.unmount();
  });

  it("a stored collage path is ignored", async () => {
    localStorage.setItem("mv-last-file", "/p/w.collage");
    settings.general.launch = "file";
    const w = await mountApp();
    await flushPromises();
    expect(invokeMock).not.toHaveBeenCalledWith("scan_media", expect.anything());
    expect(readCollageMock).not.toHaveBeenCalled();
    expect(readsOf("/p")).toBe(0);
    w.unmount();
  });

  it("a CLI file opens with its folder behind it", async () => {
    settings.general.launch = "home";
    vi.mocked(getMatches).mockResolvedValueOnce({ args: { file: { value: "/p/cli.mp4" } } } as never);
    const w = await mountApp();
    expect(w.findComponent(Viewer).props("item").path).toBe("/p/cli.mp4");
    expect(w.find(".first-run").exists()).toBe(false);
    w.findComponent(Titlebar).vm.$emit("back");
    await flushPromises();
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/p" });
    expect(w.findComponent(Titlebar).props("canBack")).toBe(false);
    w.unmount();
  });

  it("a file on the command line wins over reopen", async () => {
    localStorage.setItem("mv-last-file", "/p/a.jpg");
    settings.general.launch = "file";
    vi.mocked(getMatches).mockResolvedValueOnce({ args: { file: { value: "/p/cli.mp4" } } } as never);
    const w = await mountApp();
    expect(invokeMock).toHaveBeenCalledWith("scan_media", { path: "/p/cli.mp4", showHidden: false });
    expect(invokeMock).not.toHaveBeenCalledWith("scan_media", { path: "/p/a.jpg", showHidden: false });
    w.unmount();
  });

  it("the last folder opens in the grid with the file tree hidden", async () => {
    localStorage.setItem("mv-last-folder", "/p");
    settings.general.launch = "folder";
    settings.general.sidebarAtLaunch = false;
    const w = await mountApp();
    await flushPromises();
    expect(w.findComponent(Sidebar).exists()).toBe(false);
    expect(readsOf("/p")).toBeGreaterThan(0);
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/p" });
    w.unmount();
  });

  it("a file the user opens while reopen is still checking wins", async () => {
    localStorage.setItem("mv-last-file", "/p/a.jpg");
    settings.general.launch = "file";
    let resolveExists!: (v: boolean) => void;
    vi.mocked(exists).mockImplementationOnce(() => new Promise<boolean>((r) => (resolveExists = r)));
    const w = await mountApp();
    await app(w).openFile("/p/user.jpg");
    await flushPromises();
    resolveExists(true);
    await flushPromises();
    expect(invokeMock).not.toHaveBeenCalledWith("scan_media", { path: "/p/a.jpg", showHidden: false });
    expect(w.findComponent(Viewer).props("item").path).toBe("/p/user.jpg");
    w.unmount();
  });

  it("a file the user opens while the home folder is still checking wins", async () => {
    settings.general.launch = "home";
    settings.general.homeFolder = "/home/clips";
    let resolveExists!: (v: boolean) => void;
    vi.mocked(exists).mockImplementationOnce(() => new Promise<boolean>((r) => (resolveExists = r)));
    const w = await mountApp();
    await app(w).openFile("/p/user.jpg");
    await flushPromises();
    resolveExists(true);
    await flushPromises();
    expect(readsOf("/home/clips")).toBe(0);
    expect(w.findComponent(Viewer).props("item").path).toBe("/p/user.jpg");
    w.unmount();
  });

  it("a command-line file that fails to open still wins over reopen", async () => {
    localStorage.setItem("mv-last-file", "/p/a.jpg");
    settings.general.launch = "file";
    vi.mocked(getMatches).mockResolvedValueOnce({ args: { file: { value: "/p/bad.mp4" } } } as never);
    const base = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((cmd: string, args?: { path?: string }) =>
      cmd === "scan_media" && args?.path === "/p/bad.mp4" ? Promise.reject("scan failed") : base(cmd, args),
    );
    const w = await mountApp();
    expect(w.find(".browse-notice").text()).toBe("scan failed");
    expect(invokeMock).not.toHaveBeenCalledWith("scan_media", { path: "/p/a.jpg", showHidden: false });
    w.unmount();
  });
});

describe("App navigation", () => {
  const browse = (w: ReturnType<typeof mount>) => w.findComponent(BrowseView);
  const titlebar = (w: ReturnType<typeof mount>) => w.findComponent(Titlebar);
  async function step(w: ReturnType<typeof mount>, ev: "back" | "forward" | "home") {
    titlebar(w).vm.$emit(ev);
    await flushPromises();
  }
  async function openFolder(w: ReturnType<typeof mount>, path: string) {
    browse(w).vm.$emit("openFolder", path);
    await flushPromises();
  }
  // a folder of three pictures, newest first, so prev/next have somewhere to go
  function threePictures() {
    const base = invokeMock.getMockImplementation()!;
    const items = ["/p/a.jpg", "/p/b.jpg", "/p/c.jpg"].map((path, i) => ({
      path,
      kind: "image",
      name: path.slice(3),
      mtime: 3 - i,
      size: 0,
    }));
    invokeMock.mockImplementation((cmd: string, args?: { path?: string }) =>
      cmd === "scan_media"
        ? Promise.resolve({ items, startIndex: items.findIndex((it) => it.path === args!.path) })
        : base(cmd, args),
    );
  }

  it("deleting the folder on screen steps up to its parent", async () => {
    const w = await mountApp();
    await openFolder(w, "/p/old");
    w.findComponent(Sidebar).vm.$emit("fileDeleted", "/p/old");
    await flushPromises();
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/p" });
    // deleting some other folder leaves the view alone
    w.findComponent(Sidebar).vm.$emit("fileDeleted", "/p/other");
    await flushPromises();
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/p" });
    w.unmount();
  });

  it("deleting a pinned folder drops its pin", async () => {
    localStorage.setItem("mv-pins", JSON.stringify([{ path: "/p/old", name: "old", count: 0 }]));
    const w = await mountApp();
    browse(w).vm.$emit("fileDeleted", "/p/old");
    await flushPromises();
    expect(JSON.parse(localStorage.getItem("mv-pins")!)).toEqual([]);
    w.unmount();
  });

  it("a file handed over by a second instance can be backed out of to its folder", async () => {
    const w = await mountApp();
    await openFolder(w, "/a");
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/a" });
    singleInstanceHandlers[0]({ payload: ["omni.exe", "/b/x.mp4"] });
    await flushPromises();
    expect(w.findComponent(Viewer).props("item").path).toBe("/b/x.mp4");
    expect(browse(w).exists()).toBe(false);
    await step(w, "back");
    expect(w.findComponent(Viewer).exists()).toBe(false);
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/b" });
    expect(browse(w).props("highlight")).toBe("/b/x.mp4");
    w.unmount();
  });

  it("the folder view's arrows follow history and move through it", async () => {
    const w = await mountApp();
    await openFolder(w, "/a");
    await openFolder(w, "/b");
    expect(browse(w).props("canBack")).toBe(true);
    expect(browse(w).props("canForward")).toBe(false);
    browse(w).vm.$emit("back");
    await flushPromises();
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/a" });
    expect(browse(w).props("canForward")).toBe(true);
    browse(w).vm.$emit("forward");
    await flushPromises();
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/b" });
    w.unmount();
  });

  it("prev/next replace the history entry", async () => {
    threePictures();
    const w = await mountApp();
    await openFolder(w, "/p");
    browse(w).vm.$emit("openFile", "/p/a.jpg");
    await flushPromises();
    w.findComponent(Viewer).vm.$emit("navigate", 1);
    await flushPromises();
    w.findComponent(Viewer).vm.$emit("navigate", 1);
    await flushPromises();
    expect(w.findComponent(Viewer).props("item").path).toBe("/p/c.jpg");
    await step(w, "back");
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/p" });
    expect(browse(w).props("highlight")).toBe("/p/c.jpg");
    expect(titlebar(w).props("canBack")).toBe(false);
    w.unmount();
  });

  it("the viewer back button returns to the folder grid", async () => {
    const w = await mountApp();
    await app(w).openFile("/p/a.jpg");
    await flushPromises();
    await w.find(".back-btn").trigger("click");
    await flushPromises();
    expect(w.findComponent(Viewer).exists()).toBe(false);
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/p" });
    expect(browse(w).props("highlight")).toBe("/p/a.jpg");
    w.unmount();
  });

  it("forward re-opens the clip after back", async () => {
    const w = await mountApp();
    await app(w).openFile("/p/v.mp4");
    await flushPromises();
    expect(titlebar(w).props("canForward")).toBe(false);
    await step(w, "back");
    expect(titlebar(w).props("canForward")).toBe(true);
    await step(w, "forward");
    expect(w.findComponent(Viewer).props("item").path).toBe("/p/v.mp4");
    expect(titlebar(w).props("canForward")).toBe(false);
    expect(titlebar(w).props("canBack")).toBe(true);
    w.unmount();
  });

  it("home goes to the home folder and is disabled without one", async () => {
    const w = await mountApp();
    expect(titlebar(w).props("canHome")).toBe(false);
    settings.general.homeFolder = "/home/clips";
    await flushPromises();
    expect(titlebar(w).props("canHome")).toBe(true);
    await app(w).openFile("/p/a.jpg");
    await flushPromises();
    await step(w, "home");
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/home/clips" });
    await step(w, "back");
    expect(w.findComponent(Viewer).props("item").path).toBe("/p/a.jpg");
    w.unmount();
  });

  it("home snaps the home folder to the top of the tree", async () => {
    const base = invokeMock.getMockImplementation()!;
    const sub: Record<string, string> = { "/": "/home", "/home": "/home/clips" };
    invokeMock.mockImplementation((cmd: string, args?: { path?: string }) => {
      if (cmd === "list_drives") return Promise.resolve([{ path: "/", name: "/" }]);
      const dir = sub[args?.path ?? ""];
      if (cmd === "read_dir_entries" && dir)
        return Promise.resolve({ folders: [{ path: dir, name: dir.split("/").pop() }], files: [] });
      return base(cmd, args);
    });
    const { scrollBy: noScrollBy, scrollIntoView: noScrollIntoView } = Element.prototype;
    const scrollBy = vi.fn();
    Element.prototype.scrollBy = scrollBy;
    Element.prototype.scrollIntoView = () => {};
    settings.general.homeFolder = "/home/clips";
    const w = await mountApp();
    await app(w).openFile("/p/a.jpg");
    await flushPromises();
    scrollBy.mockClear();
    await step(w, "home");
    // rects are all zero in jsdom, so the move is just the one-row offset that
    // tucks home's row under the breadcrumb
    expect(scrollBy).toHaveBeenLastCalledWith(0, 26);
    Element.prototype.scrollBy = noScrollBy;
    Element.prototype.scrollIntoView = noScrollIntoView;
    w.unmount();
  });

  it("deleting the last file in a folder lands on the folder grid", async () => {
    const base = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((cmd: string, args?: { path?: string }) =>
      cmd === "delete_file" ? Promise.resolve() : base(cmd, args),
    );
    const w = await mountApp();
    await app(w).openFile("/p/v.mp4");
    await flushPromises();
    w.findComponent(Viewer).vm.$emit("deleteFile");
    await flushPromises();
    expect(w.findComponent(Viewer).exists()).toBe(false);
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/p" });
    expect(browse(w).props("notice")).toBeNull();
    expect(titlebar(w).props("canForward")).toBe(false);
    w.unmount();
  });

  it("on a collage, titlebar back asks to leave; a refusal stays on the wall; a yes shows the folder you entered from", async () => {
    const w = await mountApp();
    await openFolder(w, "/q");
    await openFolder(w, "/p");
    app(w).enterCollage([]);
    await flushPromises();
    expect(w.findComponent(Sidebar).props("browsing")).toBe(false);
    wallSpies.requestLeave.mockResolvedValue(false);
    await step(w, "back");
    expect(wallSpies.requestLeave).toHaveBeenCalledWith(false);
    expect(w.find(".wall-stub").exists()).toBe(true);
    wallSpies.requestLeave.mockResolvedValue(true);
    await step(w, "back");
    expect(w.find(".wall-stub").exists()).toBe(false);
    // the cursor did not move: this is where the wall was entered from
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/p" });
    expect(w.findComponent(Sidebar).props("browsing")).toBe(true);
    await step(w, "back");
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/q" });
    w.unmount();
  });

  it("mouse side buttons go back and forward", async () => {
    const w = await mountApp();
    await app(w).openFile("/p/a.jpg");
    await flushPromises();
    const down = new MouseEvent("mousedown", { button: 3, cancelable: true });
    window.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    window.dispatchEvent(new MouseEvent("mouseup", { button: 3 }));
    await flushPromises();
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/p" });
    window.dispatchEvent(new MouseEvent("mouseup", { button: 4 }));
    await flushPromises();
    expect(w.findComponent(Viewer).props("item").path).toBe("/p/a.jpg");
    // ignored while settings are open
    await w.find(".tb-gear").trigger("click");
    window.dispatchEvent(new MouseEvent("mouseup", { button: 3 }));
    await flushPromises();
    expect(w.findComponent(Viewer).exists()).toBe(true);
    w.unmount();
  });

  it("mouse back on a collage asks to leave it, like titlebar back", async () => {
    const w = await mountApp();
    await openFolder(w, "/p");
    app(w).enterCollage([]);
    await flushPromises();
    wallSpies.requestLeave.mockResolvedValue(true);
    window.dispatchEvent(new MouseEvent("mouseup", { button: 3 }));
    await flushPromises();
    expect(wallSpies.requestLeave).toHaveBeenCalled();
    expect(w.find(".wall-stub").exists()).toBe(false);
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/p" });
    w.unmount();
  });

  it("with back moved to a key, the side button no longer goes back", async () => {
    settings.keybinds.back = "Backspace";
    const w = await mountApp();
    await app(w).openFile("/p/a.jpg");
    await flushPromises();
    window.dispatchEvent(new MouseEvent("mouseup", { button: 3 }));
    await flushPromises();
    expect(w.findComponent(Viewer).exists()).toBe(true);
    w.unmount();
  });

  it("a bound back key goes back from the browse screen", async () => {
    settings.keybinds.back = "Backspace";
    const w = await mountApp();
    await openFolder(w, "/p");
    await openFolder(w, "/p/sub");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace" }));
    await flushPromises();
    expect(browse(w).props("location")).toEqual({ kind: "folder", path: "/p" });
    w.unmount();
  });
});
