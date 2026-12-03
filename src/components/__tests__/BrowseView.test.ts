import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises, enableAutoUnmount } from "@vue/test-utils";
import { ref, shallowRef } from "vue";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ message: vi.fn() }));
const requestThumbMock = vi.fn();
const cancelAllMock = vi.fn();
const cancelMock = vi.fn();
vi.mock("../../composables/thumbnails", () => ({
  requestThumb: (...args: unknown[]) => requestThumbMock(...args),
  cancel: (...args: unknown[]) => cancelMock(...args),
  cancelAll: () => cancelAllMock(),
}));

import { settings } from "../../composables/settings";
import { TREE_KEY, type FileTree } from "../../composables/treeContext";
import type { DirListing, DriveInfo, MediaItem } from "../../types";
import type { Location } from "../../composables/history";
import BrowseView from "../BrowseView.vue";

const DIR = "C:\\Videos\\Rocket League";

function file(name: string, kind: MediaItem["kind"] = "video", mtime = 1): MediaItem {
  return { path: `${DIR}\\${name}`, name, kind, mtime, size: 10 };
}

// newest first, as the backend lists them; the "BrowseView" tests run in that order
const FILES = [
  file("Rocket League 2026.10.04 - 21.22.07.DVR.mp4", "video", 3),
  file("shot.png", "image", 2),
  file("notes.pdf", "pdf", 1),
];
const FIXTURE: DirListing = {
  folders: [
    { path: `${DIR}\\Goals`, name: "Goals" },
    { path: `${DIR}\\Saves`, name: "Saves" },
  ],
  files: FILES,
};

// jsdom has no IntersectionObserver: this one reports every observed tile as
// in view unless a test narrows `inView`
let inView: (path: string) => boolean = () => true;
let lastObserver: FakeObserver | null = null;
class FakeObserver {
  constructor(private cb: IntersectionObserverCallback) {
    lastObserver = this;
  }
  // reports a tile scrolling in or out of view
  fire(el: Element, isIntersecting: boolean) {
    this.cb([{ target: el, isIntersecting } as unknown as IntersectionObserverEntry], this as never);
  }
  observe(el: Element) {
    const visible = inView((el as HTMLElement).dataset.path ?? "");
    queueMicrotask(() =>
      this.cb([{ target: el, isIntersecting: visible } as unknown as IntersectionObserverEntry], this as never),
    );
  }
  unobserve() {}
  disconnect() {}
}

function fakeTree(listing: DirListing | null) {
  const current = shallowRef(listing);
  return {
    current,
    listing: () => current.value,
    isMissing: () => current.value === null,
    roots: ref<DriveInfo[]>([]),
    isPinned: () => false,
    addPin: vi.fn(),
    removePin: vi.fn(),
    refresh: vi.fn().mockResolvedValue(undefined),
  };
}

type Props = {
  location: Location;
  drives: DriveInfo[];
  highlight: string | null;
  notice: string | null;
  resumeName: string | null;
  canBack: boolean;
  canForward: boolean;
};

async function open(listing: DirListing | null, p: Partial<Props> = {}) {
  const tree = fakeTree(listing);
  const w = mount(BrowseView, {
    props: {
      location: { kind: "folder", path: DIR },
      drives: [],
      highlight: null,
      notice: null,
      resumeName: null,
      ...p,
    },
    global: { provide: { [TREE_KEY as symbol]: tree as unknown as FileTree } },
    attachTo: document.body,
  });
  await flushPromises();
  return { w, tree };
}

enableAutoUnmount(afterEach);

const tiles = (w: Awaited<ReturnType<typeof open>>["w"]) => w.findAll(".tile");

describe("BrowseView", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    requestThumbMock.mockReset();
    requestThumbMock.mockResolvedValue(null);
    cancelAllMock.mockReset();
    cancelMock.mockReset();
    inView = () => true;
    settings.general.confirmDelete = true;
    settings.general.sortBy = "recent";
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    Element.prototype.scrollIntoView = vi.fn();
    document.body.innerHTML = "";
  });
  afterEach(() => vi.unstubAllGlobals());

  it("back and forward sit under the folder name and follow what history allows", async () => {
    const { w } = await open(FIXTURE, { canBack: true, canForward: false });
    const head = w.find(".browse-head");
    // the name row comes first, the arrows under it
    expect(head.element.firstElementChild!.textContent).toContain("Rocket League");
    const back = head.find(".back-btn");
    const forward = head.find(".forward-btn");
    expect(back.attributes("disabled")).toBeUndefined();
    expect(forward.attributes("disabled")).toBeDefined();
    await back.trigger("click");
    await forward.trigger("click");
    expect(w.emitted("back")).toHaveLength(1);
    expect(w.emitted("forward")).toBeUndefined();
  });

  it("both arrows are greyed out when there is nowhere to go", async () => {
    const { w } = await open(FIXTURE);
    expect(w.find(".back-btn").attributes("disabled")).toBeDefined();
    expect(w.find(".forward-btn").attributes("disabled")).toBeDefined();
  });

  it("shows folders first then files with counts in the header", async () => {
    const { w } = await open(FIXTURE);
    expect(w.find(".browse-head").text()).toContain("Rocket League");
    expect(w.find(".browse-head").text()).toContain("2 folders · 3 files");
    expect(tiles(w).map((t) => t.attributes("data-path"))).toEqual([
      `${DIR}\\Goals`,
      `${DIR}\\Saves`,
      ...FILES.map((f) => f.path),
    ]);
  });

  it("uses singular counts and leaves out an empty side", async () => {
    const { w } = await open({ folders: [{ path: `${DIR}\\Goals`, name: "Goals" }], files: [] });
    const head = w.find(".browse-head").text();
    expect(head).toContain("1 folder");
    expect(head).not.toContain("folders");
    expect(head).not.toContain("·");
  });

  it("clicking a folder tile emits openFolder and a file tile emits openFile", async () => {
    const { w } = await open(FIXTURE);
    await tiles(w)[0].trigger("click");
    await tiles(w)[2].trigger("click");
    expect(w.emitted("openFolder")).toEqual([[`${DIR}\\Goals`]]);
    expect(w.emitted("openFile")).toEqual([[FILES[0].path]]);
  });

  it("drives location shows a tile per drive and the This PC header", async () => {
    const drives = [
      { path: "C:\\", name: "C:" },
      { path: "D:\\", name: "D:" },
    ];
    const { w } = await open(null, { location: { kind: "drives" }, drives });
    expect(w.find(".browse-head").text()).toContain("This PC");
    expect(tiles(w).map((t) => t.text())).toEqual(["C:", "D:"]);
    await tiles(w)[1].trigger("click");
    expect(w.emitted("openFolder")).toEqual([["D:\\"]]);
  });

  it("outlines and scrolls to the highlighted tile", async () => {
    const { w } = await open(FIXTURE, { highlight: FILES[1].path });
    const t = w.find(`[data-path="${FILES[1].path.replace(/\\/g, "\\\\")}"]`);
    expect(t.classes()).toContain("highlight");
    expect(tiles(w).filter((x) => x.classes().includes("highlight"))).toHaveLength(1);
    expect(t.element.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("a listing change that shifts the highlighted tile does not scroll or move focus again", async () => {
    const { w, tree } = await open({ folders: [], files: FILES }, { highlight: FILES[2].path });
    const scroll = Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>;
    expect(scroll).toHaveBeenCalledTimes(1);
    (tiles(w)[0].element as HTMLElement).focus();
    await tiles(w)[0].trigger("keydown", { key: "ArrowRight" });
    // a file before the highlighted one goes away, so its index shifts
    tree.current.value = { folders: [], files: [FILES[1], FILES[2]] };
    await flushPromises();
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(tiles(w)[0].element);
    expect(tiles(w)[0].attributes("tabindex")).toBe("0");
  });

  it("reveals the highlight once it first appears and again when it changes", async () => {
    const { w, tree } = await open(null, { highlight: FILES[2].path });
    const scroll = Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>;
    expect(scroll).not.toHaveBeenCalled();
    tree.current.value = { folders: [], files: FILES };
    await flushPromises();
    expect(scroll).toHaveBeenCalledTimes(1);
    await w.setProps({ highlight: FILES[0].path });
    expect(scroll).toHaveBeenCalledTimes(2);
    expect(scroll.mock.contexts[1]).toBe(tiles(w)[0].element);
  });

  it("arrow keys move focus and Enter opens", async () => {
    const { w } = await open({ folders: [], files: FILES });
    (tiles(w)[0].element as HTMLElement).focus();
    await tiles(w)[0].trigger("keydown", { key: "ArrowRight" });
    expect(document.activeElement).toBe(tiles(w)[1].element);
    await tiles(w)[1].trigger("keydown", { key: "Enter" });
    expect(w.emitted("openFile")).toEqual([[FILES[1].path]]);
  });

  it("Home and End jump to the first and last tile", async () => {
    const { w } = await open(FIXTURE);
    (tiles(w)[0].element as HTMLElement).focus();
    await tiles(w)[0].trigger("keydown", { key: "End" });
    expect(document.activeElement).toBe(tiles(w)[4].element);
    await tiles(w)[4].trigger("keydown", { key: "Home" });
    expect(document.activeElement).toBe(tiles(w)[0].element);
  });

  it("a missing folder shows the notice and no tiles", async () => {
    const { w } = await open(null, { notice: "Folder not found" });
    expect(w.text()).toContain("Folder not found");
    expect(tiles(w)).toHaveLength(0);
  });

  it("video tiles show the duration badge", async () => {
    requestThumbMock.mockResolvedValue({ src: "x", duration: 62.5 });
    const { w } = await open({ folders: [], files: [FILES[0], FILES[1]] });
    const [video, image] = tiles(w);
    expect(video.find(".duration").text()).toBe("1:02");
    expect(video.find("img").attributes("src")).toBe("x");
    // stills get a tiny duration back from ffmpeg too; it is not shown
    expect(image.find(".duration").exists()).toBe(false);
  });

  it("file tiles drop the folder name and dim the extension", async () => {
    const { w } = await open({ folders: [], files: [FILES[0]] });
    const label = tiles(w)[0].find(".tile-label");
    expect(label.text()).toBe("2026.10.04 - 21.22.07.DVR.mp4");
    expect(label.find(".ext").text()).toBe(".DVR.mp4");
  });

  it("requests thumbnails only for tiles in view", async () => {
    inView = (path) => path === FILES[1].path;
    await open({ folders: [], files: FILES });
    expect(requestThumbMock).toHaveBeenCalledTimes(1);
    expect(requestThumbMock).toHaveBeenCalledWith(FILES[1]);
  });

  it("a tile that leaves view before its thumbnail arrives drops its request", async () => {
    requestThumbMock.mockImplementation(() => new Promise(() => {}));
    const { w } = await open({ folders: [], files: FILES });
    expect(requestThumbMock).toHaveBeenCalledTimes(3);
    const el = tiles(w)[1].element;
    lastObserver!.fire(el, false);
    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(cancelMock).toHaveBeenCalledWith(FILES[1]);
    // coming back asks again
    lastObserver!.fire(el, true);
    expect(requestThumbMock).toHaveBeenCalledTimes(4);
    expect(requestThumbMock).toHaveBeenLastCalledWith(FILES[1]);
  });

  it("a tile that leaves view after its thumbnail arrived cancels nothing", async () => {
    await open({ folders: [], files: FILES });
    lastObserver!.fire(document.querySelectorAll(".tile")[1], false);
    expect(cancelMock).not.toHaveBeenCalled();
  });

  it("fetches folder summaries once and shows the count and cover", async () => {
    const cover = file("Goals\\a.mp4");
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "folder_summaries"
        ? Promise.resolve([{ path: `${DIR}\\Goals`, count: 31, cover }])
        : Promise.resolve(undefined),
    );
    requestThumbMock.mockImplementation((item: MediaItem) =>
      Promise.resolve(item === cover ? { src: "cover.jpg", duration: 30 } : null),
    );
    const { w } = await open(FIXTURE);
    const calls = invokeMock.mock.calls.filter((c) => c[0] === "folder_summaries");
    expect(calls).toEqual([
      ["folder_summaries", { paths: [`${DIR}\\Goals`, `${DIR}\\Saves`], showHidden: false }],
    ]);
    const [goals, saves] = tiles(w);
    expect(goals.find(".count").text()).toBe("31");
    expect(goals.find("img").attributes("src")).toBe("cover.jpg");
    expect(goals.find(".duration").exists()).toBe(false);
    // no summary: a plain folder tile with no count
    expect(saves.find(".count").exists()).toBe(false);
    expect(saves.find(".ph-folder").exists()).toBe(true);
  });

  it("refetches folder summaries when the window regains focus", async () => {
    await open(FIXTURE);
    window.dispatchEvent(new Event("focus"));
    await flushPromises();
    expect(invokeMock.mock.calls.filter((c) => c[0] === "folder_summaries")).toHaveLength(2);
  });

  it("cancels queued thumbnails on location change and unmount", async () => {
    const { w } = await open(FIXTURE);
    cancelAllMock.mockClear();
    await w.setProps({ location: { kind: "folder", path: "C:\\Other" } });
    expect(cancelAllMock).toHaveBeenCalledTimes(1);
    w.unmount();
    expect(cancelAllMock).toHaveBeenCalledTimes(2);
  });

  it("shows the resume button when a resume name is given", async () => {
    const { w } = await open(FIXTURE, { resumeName: "wall.collage" });
    const btn = w.find(".browse-head .resume-btn");
    expect(btn.text()).toBe("Resume wall.collage");
    await btn.trigger("click");
    expect(w.emitted("resume")).toEqual([[]]);
  });

  it("deleting from the menu refreshes the folder and emits fileDeleted", async () => {
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "folder_summaries" ? Promise.resolve([]) : Promise.resolve(undefined),
    );
    const { w, tree } = await open(FIXTURE);
    await tiles(w)[2].trigger("contextmenu", { clientX: 5, clientY: 6 });
    settings.general.confirmDelete = false;
    const del = w.findAll(".menu-item").find((m) => m.text() === "Delete")!;
    await del.trigger("click");
    await flushPromises();
    expect(invokeMock).toHaveBeenCalledWith("delete_file", { path: FILES[0].path });
    expect(tree.refresh).toHaveBeenCalledWith(DIR);
    expect(w.emitted("fileDeleted")).toEqual([[FILES[0].path]]);
  });

  it("rename from the menu edits the label inline and emits fileRenamed", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "rename_file") return Promise.resolve(`${DIR}\\new.png`);
      return Promise.resolve([]);
    });
    const { w, tree } = await open(FIXTURE);
    await tiles(w)[3].trigger("contextmenu", { clientX: 5, clientY: 6 });
    await w.findAll(".menu-item").find((m) => m.text() === "Rename")!.trigger("click");
    await flushPromises();
    const input = tiles(w)[3].find("input");
    expect(document.activeElement).toBe(input.element);
    await input.setValue("new.png");
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(invokeMock).toHaveBeenCalledWith("rename_file", { path: FILES[1].path, newName: "new.png" });
    expect(tree.refresh).toHaveBeenCalledWith(DIR);
    expect(w.emitted("fileRenamed")).toEqual([[FILES[1].path, `${DIR}\\new.png`, "new.png"]]);
    expect(w.emitted("openFile")).toBeUndefined();
  });

  it("pinning a folder from the menu adds the pin", async () => {
    const { w, tree } = await open(FIXTURE);
    await tiles(w)[1].trigger("contextmenu", { clientX: 5, clientY: 6 });
    await w.findAll(".menu-item").find((m) => m.text() === "Pin folder")!.trigger("click");
    expect(tree.addPin).toHaveBeenCalledWith(`${DIR}\\Saves`, "Saves");
  });
});

describe("BrowseView sort order", () => {
  const SORTED: DirListing = {
    // the backend lists folders a-z and files newest first
    folders: [
      { path: `${DIR}\\Apex`, name: "Apex" },
      { path: `${DIR}\\Borderlands`, name: "Borderlands" },
      { path: `${DIR}\\Cyberpunk`, name: "Cyberpunk" },
    ],
    files: [
      { path: `${DIR}\\b.mp4`, name: "b.mp4", kind: "video", mtime: 3, size: 1 },
      { path: `${DIR}\\C.mp4`, name: "C.mp4", kind: "video", mtime: 2, size: 1 },
      { path: `${DIR}\\a.mp4`, name: "a.mp4", kind: "video", mtime: 1, size: 1 },
    ],
  };
  const summary = (name: string, latest: number | null) => ({
    path: `${DIR}\\${name}`,
    count: latest === null ? 0 : 1,
    cover: null,
    latest,
  });
  const order = (w: Awaited<ReturnType<typeof open>>["w"]) =>
    w.findAll(".tile").map((t) => t.attributes("data-path")!.split("\\").pop());
  // folder_summaries answers when the test says so
  function holdSummaries() {
    let answer!: (v: unknown) => void;
    let fail!: (e: unknown) => void;
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "folder_summaries"
        ? new Promise((res, rej) => {
            answer = res;
            fail = rej;
          })
        : Promise.resolve([]),
    );
    return { answer: (v: unknown) => answer(v), fail: (e: unknown) => fail(e) };
  }

  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    requestThumbMock.mockReset();
    requestThumbMock.mockResolvedValue(null);
    inView = () => true;
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    Element.prototype.scrollIntoView = vi.fn();
    document.body.innerHTML = "";
    settings.general.sortBy = "az";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    settings.general.sortBy = "az";
  });

  it("a-z puts folder and file tiles in name order", async () => {
    const { w } = await open(SORTED);
    expect(order(w)).toEqual(["Apex", "Borderlands", "Cyberpunk", "a.mp4", "b.mp4", "C.mp4"]);
  });

  it("most recent waits for folder dates, then puts the newest-clipped game first", async () => {
    settings.general.sortBy = "recent";
    const held = holdSummaries();
    const { w } = await open(SORTED);
    // files are newest first straight away; folders wait for their dates
    expect(order(w)).toEqual(["b.mp4", "C.mp4", "a.mp4"]);
    held.answer([summary("Apex", 5), summary("Borderlands", null), summary("Cyberpunk", 9)]);
    await flushPromises();
    expect(order(w)).toEqual(["Cyberpunk", "Apex", "Borderlands", "b.mp4", "C.mp4", "a.mp4"]);
  });

  it("most recent shows folders a-z when their dates can't be read", async () => {
    settings.general.sortBy = "recent";
    const held = holdSummaries();
    const { w } = await open(SORTED);
    held.fail("unreadable");
    await flushPromises();
    expect(order(w).slice(0, 3)).toEqual(["Apex", "Borderlands", "Cyberpunk"]);
  });

  it("the last folder's dates never order the next folder's tiles", async () => {
    settings.general.sortBy = "recent";
    invokeMock.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "folder_summaries" ? [summary("Apex", 1), summary("Cyberpunk", 9)] : []),
    );
    const { w, tree } = await open(SORTED);
    expect(order(w).slice(0, 3)).toEqual(["Cyberpunk", "Apex", "Borderlands"]);
    // the next folder holds folders of the same paths, but its dates are still on the way
    const held = holdSummaries();
    tree.current.value = { folders: SORTED.folders, files: [] };
    await w.setProps({ location: { kind: "folder", path: `${DIR}\\next` } });
    await flushPromises();
    expect(order(w)).toEqual([]);
    held.answer([summary("Apex", 9), summary("Cyberpunk", 1)]);
    await flushPromises();
    expect(order(w)).toEqual(["Apex", "Cyberpunk", "Borderlands"]);
  });

  it("a folder that turns up mid-session waits alone; the dated ones stay put", async () => {
    settings.general.sortBy = "recent";
    invokeMock.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "folder_summaries" ? [summary("Apex", 1), summary("Cyberpunk", 9)] : []),
    );
    const { w, tree } = await open(SORTED);
    const held = holdSummaries();
    const deadlock = { path: `${DIR}\\Deadlock`, name: "Deadlock" };
    tree.current.value = { ...SORTED, folders: [...SORTED.folders, deadlock] };
    await flushPromises();
    expect(order(w)).toEqual(["Cyberpunk", "Apex", "Borderlands", "b.mp4", "C.mp4", "a.mp4"]);
    held.answer([summary("Apex", 1), summary("Cyberpunk", 9), summary("Deadlock", 20)]);
    await flushPromises();
    expect(order(w).slice(0, 4)).toEqual(["Deadlock", "Cyberpunk", "Apex", "Borderlands"]);
  });

  it("switching the order rearranges tiles without reading the disk again", async () => {
    invokeMock.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "folder_summaries" ? [summary("Apex", 1), summary("Cyberpunk", 9)] : []),
    );
    const { w } = await open(SORTED);
    const calls = invokeMock.mock.calls.length;
    settings.general.sortBy = "recent";
    await flushPromises();
    expect(order(w)).toEqual(["Cyberpunk", "Apex", "Borderlands", "b.mp4", "C.mp4", "a.mp4"]);
    expect(invokeMock.mock.calls.length).toBe(calls);
  });
});

describe("BrowseView sort control", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    requestThumbMock.mockReset();
    requestThumbMock.mockResolvedValue(null);
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    Element.prototype.scrollIntoView = vi.fn();
    document.body.innerHTML = "";
    settings.general.sortBy = "az";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    settings.general.sortBy = "az";
  });

  it("sits beside the arrows in a folder holding two or more items", async () => {
    const { w } = await open(FIXTURE);
    expect(w.find(".browse-nav .sort-control").exists()).toBe(true);
  });

  it("is left out of a folder with one item and of This PC", async () => {
    const one = await open({ folders: [], files: [FILES[0]] });
    expect(one.w.find(".sort-control").exists()).toBe(false);
    const pc = await open(null, {
      location: { kind: "drives" },
      drives: [
        { path: "C:\\", name: "C:" },
        { path: "D:\\", name: "D:" },
      ],
    });
    expect(pc.w.find(".sort-control").exists()).toBe(false);
  });

  it("picking an order sets it app-wide", async () => {
    const { w } = await open(FIXTURE);
    await w.find(".sort-value").trigger("click");
    await w.find(".sort-option").trigger("click");
    expect(settings.general.sortBy).toBe("recent");
  });
});
