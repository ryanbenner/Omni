import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn(), message: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ watch: () => Promise.resolve(() => {}) }));

import { ask } from "@tauri-apps/plugin-dialog";
import { settings, loadSettings } from "../../composables/settings";
import Sidebar from "../Sidebar.vue";
import { useFileTree } from "../../composables/useFileTree";
import { TREE_KEY } from "../../composables/treeContext";

const ROW = 26;

function wire() {
  invokeMock.mockImplementation((cmd: string, args?: { path?: string }) => {
    if (cmd === "list_drives") return Promise.resolve([{ path: "C:\\", name: "C:" }]);
    if (cmd === "read_dir_entries") {
      if (args?.path === "C:\\")
        return Promise.resolve({
          folders: [
            { path: "C:\\A", name: "A" },
            { path: "C:\\B", name: "B" },
            { path: "C:\\C", name: "C" },
          ],
          files: [],
        });
      return Promise.resolve({ folders: [], files: [] });
    }
    return Promise.reject(`unexpected ${cmd}`);
  });
}

function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  return writeText;
}

async function mountWithPins() {
  localStorage.setItem(
    "mv-pins",
    JSON.stringify([
      { path: "C:\\A", name: "A", count: 0 },
      { path: "C:\\B", name: "B", count: 0 },
      { path: "C:\\C", name: "C", count: 0 },
    ]),
  );
  // attached so pointer events bubble up to the window-level drag listeners
  const w = mount(Sidebar, {
    props: { currentPath: null, currentFolder: null },
    attachTo: document.body,
  });
  await flushPromises();
  // jsdom has no layout: give each pin row a real vertical extent
  w.findAll(".pin-row").forEach((r, i) => {
    (r.element as HTMLElement).getBoundingClientRect = () =>
      ({ top: i * ROW, bottom: (i + 1) * ROW, height: ROW }) as DOMRect;
  });
  return w;
}

// jsdom lacks PointerEvent and its MouseEvent has read-only fields, so the
// pointer sequence is dispatched by hand instead of through trigger()
async function fire(w: ReturnType<typeof mount>, el: Element, type: string, init: MouseEventInit) {
  el.dispatchEvent(new MouseEvent(type, { bubbles: true, ...init }));
  await w.vm.$nextTick();
}

function names(w: ReturnType<typeof mount>) {
  return w.findAll(".pin-row .row-name").map((n) => n.text());
}

describe("Sidebar pin drag", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    localStorage.clear();
    document.body.innerHTML = "";
    wire();
    // jsdom has no scrollBy; opening a pin scrolls its contents under it
    Element.prototype.scrollBy = vi.fn();
  });

  it("dragging a pin shows a drop bar and reorders on release", async () => {
    const w = await mountWithPins();
    const rows = w.findAll(".pin-row");
    await fire(w, rows[0].element, "pointerdown", { button: 0, clientY: 13 });
    expect(w.find(".drop-bar").exists()).toBe(false);
    // into the lower half of row B: slot is after B
    await fire(w, rows[0].element, "pointermove", { clientY: 45 });
    expect(w.find(".drop-bar").exists()).toBe(true);
    await fire(w, rows[0].element, "pointerup", { clientY: 45 });
    expect(w.find(".drop-bar").exists()).toBe(false);
    expect(names(w)).toEqual(["B", "A", "C"]);
  });

  it("a ghost pill with the held pin's name follows the pointer", async () => {
    const w = await mountWithPins();
    const rows = w.findAll(".pin-row");
    await fire(w, rows[0].element, "pointerdown", { button: 0, clientX: 20, clientY: 13 });
    expect(w.find(".drag-ghost").exists()).toBe(false);
    await fire(w, rows[0].element, "pointermove", { clientX: 30, clientY: 45 });
    const ghost = w.find(".drag-ghost");
    expect(ghost.exists()).toBe(true);
    expect(ghost.text()).toBe("A");
    expect((ghost.element as HTMLElement).style.transform).toBe("translate(30px, 45px)");
    await fire(w, rows[0].element, "pointerup", { clientX: 30, clientY: 45 });
    expect(w.find(".drag-ghost").exists()).toBe(false);
  });

  it("no drop bar is shown at a slot that would not move the pin", async () => {
    const w = await mountWithPins();
    const rows = w.findAll(".pin-row");
    await fire(w, rows[1].element, "pointerdown", { button: 0, clientY: 39 });
    // upper half of B itself: slot 1, directly above the held row
    await fire(w, rows[1].element, "pointermove", { clientY: 30 });
    expect(w.find(".drop-bar").exists()).toBe(false);
    // lower half of B: slot 2, directly below the held row
    await fire(w, rows[1].element, "pointermove", { clientY: 48 });
    expect(w.find(".drop-bar").exists()).toBe(false);
    // lower half of C: slot 3, a real move
    await fire(w, rows[1].element, "pointermove", { clientY: 70 });
    expect(w.find(".drop-bar").exists()).toBe(true);
    await fire(w, rows[1].element, "pointerup", { clientY: 48 });
    expect(names(w)).toEqual(["A", "B", "C"]);
  });

  it("a plain click still opens the pin and does not reorder", async () => {
    const w = await mountWithPins();
    const rows = w.findAll(".pin-row");
    await fire(w, rows[1].element, "pointerdown", { button: 0, clientY: 39 });
    await fire(w, rows[1].element, "pointerup", { clientY: 40 });
    await fire(w, rows[1].element, "click", {  });
    await flushPromises();
    // the pin opens the chain down to it; the pin list stays open
    expect(w.findAll(".tree-row").map((r) => r.attributes("title"))).toEqual(["C:", "A", "B", "C"]);
    expect(w.find(".pins-head").classes()).toContain("open");
    expect(w.find(".pins-head").text()).toBe("PINNED");
    expect(names(w)).toEqual(["A", "B", "C"]);
    // only the caret folds it, to a single row, and brings it back
    await w.find(".pins-head").trigger("click");
    expect(w.find(".pins-head").classes()).toContain("closed");
    expect(w.find(".pins-list").exists()).toBe(false);
    await w.find(".pins-head").trigger("click");
    expect(names(w)).toEqual(["A", "B", "C"]);
  });

  it("the click that ends a drag does not open the pin", async () => {
    const w = await mountWithPins();
    const rows = w.findAll(".pin-row");
    await fire(w, rows[2].element, "pointerdown", { button: 0, clientY: 65 });
    await fire(w, rows[2].element, "pointermove", { clientY: 5 });
    await fire(w, rows[2].element, "pointerup", { clientY: 5 });
    await fire(w, rows[2].element, "click", {  });
    await flushPromises();
    expect(names(w)).toEqual(["C", "A", "B"]);
    expect(w.findAll(".tree-row").map((r) => r.attributes("title"))).toEqual(["C:"]);
  });
});

describe("Sidebar focus resync", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    localStorage.clear();
    document.body.innerHTML = "";
    wire();
  });

  // a pin path no other test uses, so sidebars left mounted by earlier
  // tests cannot answer the focus event for it
  it("re-reads pinned folders when the window regains focus", async () => {
    localStorage.setItem("mv-pins", JSON.stringify([{ path: "C:\\Z", name: "Z", count: 0 }]));
    const w = mount(Sidebar, { props: { currentPath: null, currentFolder: null } });
    await flushPromises();
    const readsOfZ = () =>
      invokeMock.mock.calls.filter((c) => c[0] === "read_dir_entries" && c[1].path === "C:\\Z")
        .length;
    invokeMock.mockClear();
    window.dispatchEvent(new Event("focus"));
    await flushPromises();
    expect(readsOfZ()).toBe(1);
    w.unmount();
    invokeMock.mockClear();
    window.dispatchEvent(new Event("focus"));
    await flushPromises();
    expect(readsOfZ()).toBe(0);
  });
});

describe("Sidebar collage entry", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    localStorage.clear();
    document.body.innerHTML = "";
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "list_drives") return Promise.resolve([{ path: "C:\\", name: "C:" }]);
      if (cmd === "read_dir_entries")
        return Promise.resolve({
          folders: [],
          files: [
            { path: "C:\\a.jpg", kind: "image", name: "a.jpg", mtime: 2, size: 0 },
            { path: "C:\\b.heic", kind: "image", name: "b.heic", mtime: 1, size: 0 },
            { path: "C:\\v.mp4", kind: "video", name: "v.mp4", mtime: 0, size: 0 },
          ],
        });
      return Promise.reject(`unexpected ${cmd}`);
    });
  });

  it("offers Collage for encodable images only and emits addToCollage", async () => {
    const w = mount(Sidebar, { props: { currentPath: null, currentFolder: null }, attachTo: document.body });
    await flushPromises();
    await w.find(".tree-row").trigger("click"); // expand C:
    await flushPromises();
    const rows = w.findAll(".tree-row");
    await rows[1].trigger("contextmenu", { clientX: 5, clientY: 5 }); // a.jpg
    const entry = w.findAll(".menu-item").find((m) => m.text() === "Collage");
    expect(entry).toBeDefined();
    await entry!.trigger("click");
    expect(w.emitted("addToCollage")).toEqual([["C:\\a.jpg"]]);
    await rows[2].trigger("contextmenu", { clientX: 5, clientY: 5 }); // b.heic
    expect(w.findAll(".menu-item").some((m) => m.text() === "Collage")).toBe(false);
    await rows[3].trigger("contextmenu", { clientX: 5, clientY: 5 }); // v.mp4
    expect(w.findAll(".menu-item").some((m) => m.text() === "Collage")).toBe(false);
    w.unmount();
  });
});

describe("Sidebar delete", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    vi.mocked(ask).mockReset();
    localStorage.clear();
    loadSettings();
    document.body.innerHTML = "";
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "list_drives") return Promise.resolve([{ path: "C:\\", name: "C:" }]);
      if (cmd === "read_dir_entries")
        return Promise.resolve({
          folders: [],
          files: [{ path: "C:\\a.jpg", kind: "image", name: "a.jpg", mtime: 2, size: 0 }],
        });
      if (cmd === "delete_file") return Promise.resolve();
      return Promise.reject(`unexpected ${cmd}`);
    });
  });

  async function openMenuOnA() {
    const w = mount(Sidebar, { props: { currentPath: null, currentFolder: null }, attachTo: document.body });
    await flushPromises();
    await w.find(".tree-row").trigger("click"); // expand C:
    await flushPromises();
    await w.findAll(".tree-row")[1].trigger("contextmenu", { clientX: 5, clientY: 5 });
    return w;
  }

  it("Copy path copies a file's path", async () => {
    const writeText = stubClipboard();
    const w = await openMenuOnA();
    await w.findAll(".menu-item").find((m) => m.text() === "Copy path")!.trigger("click");
    expect(writeText).toHaveBeenCalledWith("C:\\a.jpg");
    expect(w.find(".context-menu").exists()).toBe(false);
    w.unmount();
  });

  it("sidebar delete without confirmation still emits fileDeleted", async () => {
    settings.general.confirmDelete = false;
    const w = await openMenuOnA();
    await w.findAll(".menu-item").find((m) => m.text().startsWith("Delete"))!.trigger("click");
    await flushPromises();
    expect(ask).not.toHaveBeenCalled();
    expect(invokeMock).toHaveBeenCalledWith("delete_file", { path: "C:\\a.jpg" });
    expect(w.emitted("fileDeleted")).toEqual([["C:\\a.jpg"]]);
    w.unmount();
  });

  it("asks in a pill where the menu was when confirmation is on and deletes only on Yes", async () => {
    const w = await openMenuOnA();
    await w.findAll(".tree-row")[1].trigger("contextmenu", { clientX: 140, clientY: 110 });
    const menu = w.find(".context-menu").element as HTMLElement;
    expect([menu.style.left, menu.style.top]).toEqual(["140px", "110px"]);
    await w.findAll(".menu-item").find((m) => m.text().startsWith("Delete"))!.trigger("click");
    expect(w.find(".context-menu").exists()).toBe(false);
    const pop = w.find(".confirm-pop");
    expect(pop.text()).toContain("Are you sure?");
    const style = (pop.element as HTMLElement).style;
    expect([style.left, style.top, style.bottom]).toEqual(["140px", "110px", ""]);
    expect(ask).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalledWith("delete_file", expect.anything());
    await pop.find(".btn-no").trigger("click");
    expect(w.find(".confirm-pop").exists()).toBe(false);
    expect(invokeMock).not.toHaveBeenCalledWith("delete_file", expect.anything());
    await w.findAll(".tree-row")[1].trigger("contextmenu", { clientX: 5, clientY: 5 });
    await w.findAll(".menu-item").find((m) => m.text().startsWith("Delete"))!.trigger("click");
    await w.find(".confirm-pop .btn-yes").trigger("click");
    await flushPromises();
    expect(w.find(".confirm-pop").exists()).toBe(false);
    expect(invokeMock).toHaveBeenCalledWith("delete_file", { path: "C:\\a.jpg" });
    expect(w.emitted("fileDeleted")).toEqual([["C:\\a.jpg"]]);
    w.unmount();
  });

  it("a press elsewhere or Escape closes the pill with no action", async () => {
    const w = await openMenuOnA();
    await w.findAll(".menu-item").find((m) => m.text().startsWith("Delete"))!.trigger("click");
    window.dispatchEvent(new Event("pointerdown"));
    await w.vm.$nextTick();
    expect(w.find(".confirm-pop").exists()).toBe(false);
    await w.findAll(".tree-row")[1].trigger("contextmenu", { clientX: 5, clientY: 5 });
    await w.findAll(".menu-item").find((m) => m.text().startsWith("Delete"))!.trigger("click");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await w.vm.$nextTick();
    expect(w.find(".confirm-pop").exists()).toBe(false);
    expect(invokeMock).not.toHaveBeenCalledWith("delete_file", expect.anything());
    w.unmount();
  });
});

describe("Sidebar pin list scrolling", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    localStorage.clear();
    document.body.innerHTML = "";
    wire();
    Element.prototype.scrollBy = vi.fn();
  });

  it("pinning a folder scrolls the list to the bottom", async () => {
    const w = await mountWithPins();
    const list = w.find(".pins-list").element as HTMLElement;
    const set = vi.fn();
    Object.defineProperty(list, "scrollHeight", { value: 300, configurable: true });
    Object.defineProperty(list, "scrollTop", { get: () => 0, set, configurable: true });
    await w.find(".tree-row").trigger("click"); // expand C:
    await flushPromises();
    await w.findAll(".tree-row")[1].trigger("contextmenu", { clientX: 5, clientY: 5 }); // A, already pinned
    expect(w.findAll(".menu-item").find((m) => m.text() === "Unpin folder")).toBeDefined();
    await w.findAll(".menu-item").find((m) => m.text() === "Unpin folder")!.trigger("click");
    expect(set).not.toHaveBeenCalled();
    await w.findAll(".tree-row")[1].trigger("contextmenu", { clientX: 5, clientY: 5 }); // pin A again
    await w.findAll(".menu-item").find((m) => m.text() === "Pin folder")!.trigger("click");
    await flushPromises();
    expect(names(w)).toEqual(["B", "C", "A"]);
    expect(set).toHaveBeenCalledWith(300);
    w.unmount();
  });

  it("the drop slot follows the pointer when the list scrolls under a held pin", async () => {
    const w = await mountWithPins();
    const rows = w.findAll(".pin-row");
    await fire(w, rows[0].element, "pointerdown", { button: 0, clientY: 13 });
    await fire(w, rows[0].element, "pointermove", { clientY: 45 });
    expect(w.findAll(".pin-row")[1].element.previousElementSibling?.classList.contains("drop-bar")).toBe(false);
    // the list scrolled up by one row: the same pointer now sits over C
    w.findAll(".pin-row").forEach((r, i) => {
      (r.element as HTMLElement).getBoundingClientRect = () =>
        ({ top: i * ROW - ROW, bottom: (i + 1) * ROW - ROW, height: ROW }) as DOMRect;
    });
    await w.find(".pins-list").trigger("scroll");
    // lower half of C now: the slot is after it
    const bars = w.findAll(".drop-bar");
    expect(bars).toHaveLength(1);
    expect(bars[0].element.previousElementSibling).toBe(w.findAll(".pin-row")[2].element);
    await fire(w, rows[0].element, "pointerup", { clientY: 45 });
    w.unmount();
  });
});

describe("Sidebar pin context menu", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    localStorage.clear();
    document.body.innerHTML = "";
    wire();
  });

  it("right-clicking a pinned row offers Unpin folder and removes the pin", async () => {
    const w = await mountWithPins();
    await w.findAll(".pin-row")[1].trigger("contextmenu", { clientX: 5, clientY: 5 });
    const entry = w.findAll(".menu-item").find((m) => m.text() === "Unpin folder");
    expect(entry).toBeDefined();
    await entry!.trigger("click");
    expect(names(w)).toEqual(["A", "C"]);
    expect(w.find(".context-menu").exists()).toBe(false);
    w.unmount();
  });

  it("Copy path copies a folder's path and closes the menu", async () => {
    const writeText = stubClipboard();
    const w = await mountWithPins();
    await w.findAll(".pin-row")[1].trigger("contextmenu", { clientX: 5, clientY: 5 });
    await w.findAll(".menu-item").find((m) => m.text() === "Copy path")!.trigger("click");
    expect(writeText).toHaveBeenCalledWith("C:\\B");
    expect(w.find(".context-menu").exists()).toBe(false);
    w.unmount();
  });
});

describe("Sidebar reveal folder", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    localStorage.clear();
    document.body.innerHTML = "";
    // jsdom has no scrollIntoView
    Element.prototype.scrollIntoView = vi.fn();
    invokeMock.mockImplementation((cmd: string, args?: { path?: string }) => {
      if (cmd === "list_drives") return Promise.resolve([{ path: "C:\\", name: "C:" }]);
      if (cmd === "read_dir_entries") {
        if (args?.path === "C:\\") return Promise.resolve({ folders: [{ path: "C:\\Pics", name: "Pics" }], files: [] });
        if (args?.path === "C:\\Pics\\Sub")
          return Promise.resolve({
            folders: [],
            files: [{ path: "C:\\Pics\\Sub\\x.jpg", kind: "image", name: "x.jpg", mtime: 3, size: 0 }],
          });
        if (args?.path === "C:\\Pics")
          return Promise.resolve({
            folders: [{ path: "C:\\Pics\\Sub", name: "Sub" }],
            files: [
              { path: "C:\\Pics\\a.jpg", kind: "image", name: "a.jpg", mtime: 2, size: 0 },
              { path: "C:\\Pics\\b.jpg", kind: "image", name: "b.jpg", mtime: 1, size: 0 },
            ],
          });
      }
      return Promise.reject(`unexpected ${cmd} ${args?.path}`);
    });
  });

  it("a file opened after mounting scrolls the minimum, so a visible row stays put", async () => {
    const w = mount(Sidebar, {
      props: { currentPath: null, currentFolder: null },
      attachTo: document.body,
    });
    await flushPromises();
    vi.mocked(Element.prototype.scrollIntoView).mockClear();
    await w.setProps({ currentPath: "C:\\Pics\\a.jpg", currentFolder: "C:\\Pics" });
    await flushPromises();
    expect(w.find(".tree-row.selected").attributes("title")).toBe("a.jpg");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalledWith({ block: "center" });
    w.unmount();
  });

  it("a long last folder name folds the middle before it is cut short", async () => {
    // jsdom has no layout: the row never overflows, the last name reports
    // being cut only while the middle folders still show
    const sw = Object.getOwnPropertyDescriptor(Element.prototype, "scrollWidth")!;
    const cw = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth")!;
    Object.defineProperty(Element.prototype, "clientWidth", {
      get() { return (this as Element).classList.contains("last") ? 40 : 200; },
      configurable: true,
    });
    Object.defineProperty(Element.prototype, "scrollWidth", {
      get() {
        const el = this as Element;
        if (el.classList.contains("last")) return el.parentElement?.querySelector(".crumb-more") ? 40 : 90;
        return el.classList.contains("crumbs") ? 200 : 0;
      },
      configurable: true,
    });
    try {
      const w = mount(Sidebar, {
        props: { currentPath: "C:\\Pics\\Sub\\x.jpg", currentFolder: "C:\\Pics\\Sub" },
        attachTo: document.body,
      });
      await flushPromises();
      scrolledBy(w, 60);
      await w.find(".scroll").trigger("scroll");
      await flushPromises();
      expect(stackNames(w)).toEqual(["C:", "Sub"]);
      expect(w.find(".crumb-more").exists()).toBe(true);
      w.unmount();
    } finally {
      Object.defineProperty(Element.prototype, "scrollWidth", sw);
      Object.defineProperty(Element.prototype, "clientWidth", cw);
    }
  });

  it("the first file reveal centers the file; later ones scroll the minimum", async () => {
    const w = mount(Sidebar, {
      props: { currentPath: "C:\\Pics\\b.jpg", currentFolder: "C:\\Pics" },
      attachTo: document.body,
    });
    await flushPromises();
    expect(w.find(".tree-row.selected").attributes("title")).toBe("b.jpg");
    expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({ block: "center" });
    await w.setProps({ currentPath: "C:\\Pics\\a.jpg" });
    await flushPromises();
    expect(w.find(".tree-row.selected").attributes("title")).toBe("a.jpg");
    expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
    w.unmount();
  });

  // the row each scrollIntoView call was made on, by title
  const scrolledRows = () =>
    vi.mocked(Element.prototype.scrollIntoView).mock.contexts.map((el) => (el as HTMLElement).getAttribute("title"));

  // also the launch case: the tree mounts first, then the app navigates to the folder
  it("navigating to a folder scrolls its row into view the minimum", async () => {
    const tree = useFileTree(() => {});
    await tree.init();
    const w = mount(Sidebar, {
      props: { currentPath: null, currentFolder: null, browsing: true },
      global: { provide: { [TREE_KEY as symbol]: tree } },
      attachTo: document.body,
    });
    await flushPromises();
    vi.mocked(Element.prototype.scrollIntoView).mockClear();
    await tree.navigateTo("C:\\Pics\\Sub", null);
    await flushPromises();
    expect(w.find(".tree-row.selected").attributes("title")).toBe("Sub");
    expect(scrolledRows()).toEqual(["Sub"]);
    expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
    w.unmount();
  });

  it("a tree shown with a folder already in view centers it", async () => {
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.navigateTo("C:\\Pics", null);
    const w = mount(Sidebar, {
      props: { currentPath: null, currentFolder: null, browsing: true },
      global: { provide: { [TREE_KEY as symbol]: tree } },
      attachTo: document.body,
    });
    await flushPromises();
    expect(scrolledRows()).toEqual(["Pics"]);
    expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({ block: "center" });
    w.unmount();
  });

  it("backing out of a file to its folder scrolls the folder row into view", async () => {
    const tree = useFileTree(() => {});
    await tree.init();
    await tree.navigateTo("C:\\Pics", null);
    const w = mount(Sidebar, {
      props: { currentPath: "C:\\Pics\\a.jpg", currentFolder: "C:\\Pics", browsing: true },
      global: { provide: { [TREE_KEY as symbol]: tree } },
      attachTo: document.body,
    });
    await flushPromises();
    vi.mocked(Element.prototype.scrollIntoView).mockClear();
    await w.setProps({ currentPath: null });
    await flushPromises();
    expect(w.find(".tree-row.selected").attributes("title")).toBe("Pics");
    expect(scrolledRows()).toEqual(["Pics"]);
    expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
    w.unmount();
  });

  // jsdom has no layout: place the tree's first row `hidden` px above the top edge
  function scrolledBy(w: ReturnType<typeof mount>, hidden: number) {
    (w.find(".scroll").element as HTMLElement).getBoundingClientRect = () => ({ top: 28 }) as DOMRect;
    (w.find(".tree-row").element as HTMLElement).getBoundingClientRect = () =>
      ({ top: 28 - hidden }) as DOMRect;
  }
  const stackNames = (w: ReturnType<typeof mount>) => w.findAll(".crumb").map((r) => r.text());

  it("the open folders above the first visible row read as one breadcrumb row, drive first", async () => {
    const w = mount(Sidebar, {
      props: { currentPath: "C:\\Pics\\Sub\\x.jpg", currentFolder: "C:\\Pics\\Sub" },
      attachTo: document.body,
    });
    await flushPromises();
    expect(w.findAll(".tree-row").map((r) => r.attributes("title"))).toEqual([
      "C:", "Pics", "Sub", "x.jpg", "a.jpg", "b.jpg",
    ]);
    expect(w.find(".crumbs").exists()).toBe(false);
    // rows C:, Pics and part of Sub are above the edge: all three stack
    scrolledBy(w, 60);
    await w.find(".scroll").trigger("scroll");
    expect(stackNames(w)).toEqual(["C:", "Pics", "Sub"]);
    // a.jpg at the edge: Sub has ended, only C: and Pics enclose it
    scrolledBy(w, 26 * 4);
    await w.find(".scroll").trigger("scroll");
    expect(stackNames(w)).toEqual(["C:", "Pics"]);
    // the drive row exactly at the edge is still visible: nothing stacks
    scrolledBy(w, 0);
    await w.find(".scroll").trigger("scroll");
    expect(w.find(".crumbs").exists()).toBe(false);
    w.unmount();
  });

  it("a chain too wide for the row hides middle folders behind an ellipsis", async () => {
    const w = mount(Sidebar, {
      props: { currentPath: "C:\\Pics\\Sub\\x.jpg", currentFolder: "C:\\Pics\\Sub" },
      attachTo: document.body,
    });
    await flushPromises();
    scrolledBy(w, 60);
    await w.find(".scroll").trigger("scroll");
    // jsdom has no layout: pretend each segment is 100 px wide in a 200 px row
    const row = w.find(".crumbs").element;
    Object.defineProperty(row, "clientWidth", { get: () => 200, configurable: true });
    Object.defineProperty(row, "scrollWidth", {
      get: () => row.querySelectorAll(".crumb").length * 100,
      configurable: true,
    });
    scrolledBy(w, 26 * 4);
    await w.find(".scroll").trigger("scroll"); // C:, Pics fit as they are
    await flushPromises();
    expect(stackNames(w)).toEqual(["C:", "Pics"]);
    expect(w.find(".crumb-more").exists()).toBe(false);
    scrolledBy(w, 60);
    await w.find(".scroll").trigger("scroll"); // C:, Pics, Sub do not: Pics folds into the ellipsis
    await flushPromises();
    expect(stackNames(w)).toEqual(["C:", "Sub"]);
    expect(w.find(".crumb-more").text()).toBe("…");
    expect(w.findAll(".crumb-sep")).toHaveLength(2);
    w.unmount();
  });

  // a live scroll box: the first row sits 30 px into the content, below the heading
  function scrollable(w: ReturnType<typeof mount>, top: number) {
    const el = w.find(".scroll").element as HTMLElement;
    let pos = top;
    Object.defineProperty(el, "scrollTop", { get: () => pos, set: (v) => (pos = v), configurable: true });
    el.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    (w.find(".tree-row").element as HTMLElement).getBoundingClientRect = () => ({ top: 30 - pos }) as DOMRect;
    return el;
  }
  function notch(el: HTMLElement, deltaY: number) {
    const e = new WheelEvent("wheel", { deltaY, cancelable: true, bubbles: true });
    el.dispatchEvent(e);
    return e.defaultPrevented;
  }

  it("a notch that would carry a folder's first row past the edge stops it flush under the stack", async () => {
    const w = mount(Sidebar, {
      props: { currentPath: "C:\\Pics\\Sub\\x.jpg", currentFolder: "C:\\Pics\\Sub" },
      attachTo: document.body,
    });
    await flushPromises();
    // C:, Pics and Sub are open: their first rows reach the edge at 56, 82 and 108
    const el = scrollable(w, 0);
    expect(notch(el, 100)).toBe(true);
    expect(el.scrollTop).toBe(56);
    w.unmount();
  });

  it("the notch after a catch scrolls freely, and the one after that can catch again", async () => {
    const w = mount(Sidebar, {
      props: { currentPath: "C:\\Pics\\Sub\\x.jpg", currentFolder: "C:\\Pics\\Sub" },
      attachTo: document.body,
    });
    await flushPromises();
    const el = scrollable(w, 0);
    notch(el, 100);
    // 82 is in reach, but this notch is the release
    expect(notch(el, 100)).toBe(false);
    expect(el.scrollTop).toBe(56);
    // the browser carried it on to 156; heading back up, the nearest catch is 108
    el.scrollTop = 156;
    expect(notch(el, -100)).toBe(true);
    expect(el.scrollTop).toBe(108);
    w.unmount();
  });

  it("a notch that crosses no folder's first row scrolls as usual", async () => {
    const w = mount(Sidebar, {
      props: { currentPath: "C:\\Pics\\Sub\\x.jpg", currentFolder: "C:\\Pics\\Sub" },
      attachTo: document.body,
    });
    await flushPromises();
    const el = scrollable(w, 0);
    expect(notch(el, 20)).toBe(false);
    // sitting on a catch already: leaving it is never caught by it
    el.scrollTop = 56;
    expect(notch(el, -20)).toBe(false);
    expect(el.scrollTop).toBe(56);
    w.unmount();
  });

  it("opening a pin can open its first file, in tree order", async () => {
    Element.prototype.scrollBy = vi.fn();
    localStorage.setItem("mv-pins", JSON.stringify([{ path: "C:\\Pics", name: "Pics", count: 0 }]));
    loadSettings();
    settings.general.openPinFirst = true;
    const w = mount(Sidebar, { props: { currentPath: null, currentFolder: null }, attachTo: document.body });
    await flushPromises();
    await w.find(".pin-row").trigger("click");
    await flushPromises();
    // Pics holds the folder Sub first; its own first file is a.jpg
    expect(w.emitted("openFile")).toEqual([["C:\\Pics\\a.jpg"]]);
    await w.find(".pin-row").trigger("click"); // closes the tree, opens nothing
    await flushPromises();
    expect(w.emitted("openFile")).toHaveLength(1);
    settings.general.openPinFirst = false;
    w.unmount();
  });

  it("clicking a stacked folder closes it, and what was inside, and scrolls it to the top", async () => {
    Element.prototype.scrollBy = vi.fn();
    const w = mount(Sidebar, {
      props: { currentPath: "C:\\Pics\\Sub\\x.jpg", currentFolder: "C:\\Pics\\Sub" },
      attachTo: document.body,
    });
    await flushPromises();
    scrolledBy(w, 60);
    await w.find(".scroll").trigger("scroll");
    await w.findAll(".crumb")[1].trigger("click"); // Pics
    await flushPromises();
    expect(w.findAll(".tree-row").map((r) => r.attributes("title"))).toEqual(["C:", "Pics"]);
    expect(Element.prototype.scrollBy).toHaveBeenCalled();
    await w.findAll(".tree-row")[1].trigger("click"); // reopen Pics: Sub stayed closed
    await flushPromises();
    expect(w.findAll(".tree-row").map((r) => r.attributes("title"))).toEqual([
      "C:", "Pics", "Sub", "a.jpg", "b.jpg",
    ]);
    w.unmount();
  });

  it("opening a pin reveals its chain and scrolls its row just out of view", async () => {
    const scrollBy = vi.fn();
    Element.prototype.scrollBy = scrollBy;
    localStorage.setItem("mv-pins", JSON.stringify([{ path: "C:\\Pics\\Sub", name: "Sub", count: 0 }]));
    const w = mount(Sidebar, { props: { currentPath: null, currentFolder: null }, attachTo: document.body });
    await flushPromises();
    await w.find(".pin-row").trigger("click");
    await flushPromises();
    expect(w.findAll(".tree-row").map((r) => r.attributes("title"))).toEqual([
      "C:", "Pics", "Sub", "x.jpg", "a.jpg", "b.jpg",
    ]);
    // rects are all zero in jsdom, so the move is just the requested -26 offset
    expect(scrollBy).toHaveBeenLastCalledWith(0, 26);
    w.unmount();
  });
});

describe("Sidebar browse navigation", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    localStorage.clear();
    document.body.innerHTML = "";
    wire();
    Element.prototype.scrollBy = vi.fn();
    settings.general.openPinFirst = false;
  });

  async function mountBrowsing(browsing = true) {
    const w = mount(Sidebar, {
      props: { currentPath: null, currentFolder: null, browsing },
      attachTo: document.body,
    });
    await flushPromises();
    return w;
  }

  it("a folder row click emits openFolder while browsing", async () => {
    const w = await mountBrowsing();
    await w.findAll(".tree-row")[0].trigger("click");
    await flushPromises();
    expect(w.emitted("openFolder")).toEqual([["C:\\"]]);
    expect(w.findAll(".tree-row")).toHaveLength(1);
    w.unmount();
  });

  it("clicking the highlighted folder's row opens and closes it", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const tree = useFileTree(() => {});
    await tree.init();
    const w = mount(Sidebar, {
      props: {
        currentPath: null,
        currentFolder: null,
        browsing: true,
        // the app answers openFolder by moving the shared tree there
        onOpenFolder: (p: string) => tree.navigateTo(p, null),
      },
      global: { provide: { [TREE_KEY as symbol]: tree } },
      attachTo: document.body,
    });
    await flushPromises();
    const row = () => w.findAll(".tree-row")[0];
    // first click goes there, which opens it
    await row().trigger("click");
    await flushPromises();
    expect(tree.viewDir.value).toBe("C:\\");
    expect(row().classes()).toContain("selected");
    expect(w.findAll(".tree-row")).toHaveLength(4);
    // now it is the highlighted folder: the row toggles it, without going anywhere again
    await row().trigger("click");
    await flushPromises();
    expect(w.findAll(".tree-row")).toHaveLength(1);
    await row().trigger("click");
    await flushPromises();
    expect(w.findAll(".tree-row")).toHaveLength(4);
    expect(w.emitted("openFolder")).toEqual([["C:\\"]]);
    w.unmount();
  });

  it("the caret only toggles", async () => {
    const w = await mountBrowsing();
    await w.findAll(".tree-row")[0].find(".caret").trigger("click");
    await flushPromises();
    expect(w.emitted("openFolder")).toBeUndefined();
    expect(w.findAll(".tree-row")).toHaveLength(4);
    w.unmount();
  });

  it("while a collage is open a folder row click toggles as before", async () => {
    const w = await mountBrowsing(false);
    await w.findAll(".tree-row")[0].trigger("click");
    await flushPromises();
    expect(w.emitted("openFolder")).toBeUndefined();
    expect(w.findAll(".tree-row")).toHaveLength(4);
    w.unmount();
  });

  it("a pin click emits openFolder, then openFile when openPinFirst is on", async () => {
    localStorage.setItem("mv-pins", JSON.stringify([{ path: "C:\\A", name: "A", count: 0 }]));
    const w = await mountBrowsing();
    await w.find(".pin-row").trigger("click");
    await flushPromises();
    expect(w.emitted("openFolder")).toEqual([["C:\\A"]]);
    expect(w.emitted("openFile")).toBeUndefined();
    w.unmount();

    settings.general.openPinFirst = true;
    invokeMock.mockImplementation((cmd: string, args?: { path?: string }) => {
      if (cmd === "list_drives") return Promise.resolve([{ path: "C:\\", name: "C:" }]);
      if (cmd === "read_dir_entries") {
        if (args?.path === "C:\\") return Promise.resolve({ folders: [{ path: "C:\\A", name: "A" }], files: [] });
        if (args?.path === "C:\\A")
          return Promise.resolve({
            folders: [],
            files: [{ path: "C:\\A\\x.jpg", name: "x.jpg", mediaKind: "image", mtime: 1, size: 1 }],
          });
      }
      return Promise.reject(`unexpected ${cmd}`);
    });
    const w2 = await mountBrowsing();
    await w2.find(".pin-row").trigger("click");
    await flushPromises();
    expect(w2.emitted("openFolder")).toEqual([["C:\\A"]]);
    expect(w2.emitted("openFile")).toEqual([["C:\\A\\x.jpg"]]);
    settings.general.openPinFirst = false;
    w2.unmount();
  });

  it("a pin click while browsing leaves the pin heading the breadcrumb", async () => {
    invokeMock.mockImplementation((cmd: string, args?: { path?: string }) => {
      if (cmd === "list_drives") return Promise.resolve([{ path: "C:\\", name: "C:" }]);
      if (cmd === "read_dir_entries") {
        if (args?.path === "C:\\") return Promise.resolve({ folders: [{ path: "C:\\A", name: "A" }], files: [] });
        if (args?.path === "C:\\A")
          return Promise.resolve({
            folders: [],
            files: [
              { path: "C:\\A\\x.jpg", name: "x.jpg", mediaKind: "image", mtime: 2, size: 1 },
              { path: "C:\\A\\y.jpg", name: "y.jpg", mediaKind: "image", mtime: 1, size: 1 },
            ],
          });
      }
      return Promise.reject(`unexpected ${cmd}`);
    });
    localStorage.setItem("mv-pins", JSON.stringify([{ path: "C:\\A", name: "A", count: 0 }]));

    // a scroller of 26px rows: each row's top is its slot minus how far the tree has scrolled
    let scrollTop = 0;
    const ops: string[] = [];
    const rect = Element.prototype.getBoundingClientRect;
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const i = [...document.querySelectorAll(".scroll .tree-row")].indexOf(this);
      return { top: i < 0 ? 0 : i * 26 - scrollTop } as DOMRect;
    };
    Element.prototype.scrollBy = function (_x: number, y: number) {
      scrollTop += y;
      ops.push(`scrollBy ${y}`);
    } as typeof Element.prototype.scrollBy;
    Element.prototype.scrollIntoView = function (this: Element) {
      ops.push(`scrollIntoView ${this.getAttribute("title")}`);
    };

    const tree = useFileTree(() => {});
    await tree.init();
    const w = mount(Sidebar, {
      props: {
        currentPath: null,
        currentFolder: null,
        browsing: true,
        // the app answers openFolder by moving the shared tree there
        onOpenFolder: (p: string) => tree.navigateTo(p, null),
      },
      global: { provide: { [TREE_KEY as symbol]: tree } },
      attachTo: document.body,
    });
    await flushPromises();
    ops.length = 0;
    await w.find(".pin-row").trigger("click");
    await flushPromises();

    expect(tree.viewDir.value).toBe("C:\\A");
    // A sits one row above the top edge, where the breadcrumb shows it, and nothing pulls it back
    expect(ops).toEqual(["scrollBy 52"]);

    Element.prototype.getBoundingClientRect = rect;
    Element.prototype.scrollIntoView = scrollIntoView;
    w.unmount();
  });

  it("snapToTop leaves a folder the tree just moved to heading the breadcrumb", async () => {
    let scrollTop = 0;
    const rect = Element.prototype.getBoundingClientRect;
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const i = [...document.querySelectorAll(".scroll .tree-row")].indexOf(this);
      return { top: i < 0 ? 0 : i * 26 - scrollTop } as DOMRect;
    };
    Element.prototype.scrollBy = function (_x: number, y: number) {
      scrollTop += y;
    } as typeof Element.prototype.scrollBy;
    Element.prototype.scrollIntoView = () => {};

    const tree = useFileTree(() => {});
    await tree.init();
    const w = mount(Sidebar, {
      props: { currentPath: null, currentFolder: null, browsing: true },
      global: { provide: { [TREE_KEY as symbol]: tree } },
      attachTo: document.body,
    });
    await flushPromises();
    // the app moves the tree home, then snaps it, without waiting for a render
    await tree.navigateTo("C:\\B", null);
    await (w.vm as unknown as { snapToTop: (dir: string) => Promise<void> }).snapToTop("C:\\B");
    await flushPromises();

    // rows C:, A, B, C: B's row sits one row above the top edge
    expect(scrollTop).toBe(3 * 26);

    Element.prototype.getBoundingClientRect = rect;
    Element.prototype.scrollIntoView = scrollIntoView;
    w.unmount();
  });

  it("the pin of the viewed folder is highlighted", async () => {
    localStorage.setItem(
      "mv-pins",
      JSON.stringify([
        { path: "C:\\A", name: "A", count: 0 },
        { path: "C:\\B", name: "B", count: 0 },
      ]),
    );
    const tree = useFileTree(() => {});
    await tree.init();
    const w = mount(Sidebar, {
      props: { currentPath: null, currentFolder: null, browsing: true },
      global: { provide: { [TREE_KEY as symbol]: tree } },
      attachTo: document.body,
    });
    await flushPromises();
    const active = () => w.findAll(".pin-row").map((r) => r.classes().includes("active"));
    expect(active()).toEqual([false, false]);
    tree.viewDir.value = "C:\\B";
    await flushPromises();
    expect(active()).toEqual([false, true]);
    await w.setProps({ currentPath: "C:\\A\\x.jpg" });
    await flushPromises();
    expect(active()[0]).toBe(true);
    w.unmount();
  });
});
