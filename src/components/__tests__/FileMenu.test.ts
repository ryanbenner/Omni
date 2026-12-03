import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ message: vi.fn() }));

import { settings, loadSettings } from "../../composables/settings";
import FileMenu from "../FileMenu.vue";

type Props = { path: string; name: string; kind: "file" | "folder"; pinned: boolean };

function open(p: Partial<Props> = {}) {
  return mount(FileMenu, {
    props: { x: 10, y: 20, path: "C:\\dir\\a.png", name: "a.png", kind: "file", pinned: false, ...p },
  });
}
const labels = (w: ReturnType<typeof open>) => w.findAll(".menu-item").map((m) => m.text());
const item = (w: ReturnType<typeof open>, text: string) =>
  w.findAll(".menu-item").find((m) => m.text().startsWith(text))!;

describe("FileMenu", () => {
  beforeEach(async () => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
    await loadSettings();
    settings.general.confirmDelete = true;
  });

  it("file menu lists collage only for collage-able pictures", () => {
    expect(labels(open({ name: "a.png" }))).toContain("Collage");
    expect(labels(open({ name: "a.mp4" }))).not.toContain("Collage");
  });

  it("folder menu shows pin or unpin from the pinned prop", () => {
    expect(labels(open({ kind: "folder", pinned: false }))).toContain("Pin folder");
    expect(labels(open({ kind: "folder", pinned: true }))).toContain("Unpin folder");
  });

  it("folder delete is greyed out unless the folder is empty", async () => {
    invokeMock.mockImplementation((cmd: string) => Promise.resolve(cmd === "is_dir_empty" ? false : undefined));
    const full = open({ kind: "folder", name: "Clips", path: "C:\\dir\\Clips" });
    await flushPromises();
    expect(invokeMock).toHaveBeenCalledWith("is_dir_empty", { path: "C:\\dir\\Clips" });
    expect(item(full, "Delete").attributes("disabled")).toBeDefined();
    expect(item(full, "Delete").attributes("title")).toBe("Only empty folders can be deleted");
    invokeMock.mockImplementation((cmd: string) => Promise.resolve(cmd === "is_dir_empty" ? true : undefined));
    const empty = open({ kind: "folder", name: "Old", path: "C:\\dir\\Old" });
    await flushPromises();
    expect(item(empty, "Delete").attributes("disabled")).toBeUndefined();
  });

  it("deleting an empty folder asks first, then moves it to the recycle bin", async () => {
    invokeMock.mockImplementation((cmd: string) => Promise.resolve(cmd === "is_dir_empty" ? true : undefined));
    const w = open({ kind: "folder", name: "Old", path: "C:\\dir\\Old" });
    await flushPromises();
    await item(w, "Delete").trigger("click");
    expect(w.find(".confirm-pop").text()).toContain("Are you sure?");
    await w.find(".confirm-pop .btn-yes").trigger("click");
    await flushPromises();
    expect(invokeMock).toHaveBeenCalledWith("delete_empty_folder", { path: "C:\\dir\\Old" });
    expect(invokeMock).not.toHaveBeenCalledWith("delete_file", expect.anything());
    expect(w.emitted("deleted")).toEqual([["C:\\dir\\Old"]]);
  });

  it("a folder delete the backend refuses emits nothing", async () => {
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "is_dir_empty"
        ? Promise.resolve(true)
        : cmd === "delete_empty_folder"
          ? Promise.reject("This folder isn't empty.")
          : Promise.resolve(undefined),
    );
    settings.general.confirmDelete = false;
    const w = open({ kind: "folder", name: "Old", path: "C:\\dir\\Old" });
    await flushPromises();
    await item(w, "Delete").trigger("click");
    await flushPromises();
    expect(w.emitted("deleted")).toBeUndefined();
    expect(w.emitted("close")).toBeTruthy();
  });

  it("delete asks first when confirmDelete is on and emits deleted after yes", async () => {
    const w = open();
    await item(w, "Delete").trigger("click");
    expect(w.find(".confirm-pop").text()).toContain("Are you sure?");
    expect(invokeMock).not.toHaveBeenCalledWith("delete_file", expect.anything());
    await w.find(".confirm-pop .btn-yes").trigger("click");
    await flushPromises();
    expect(invokeMock).toHaveBeenCalledWith("delete_file", { path: "C:\\dir\\a.png" });
    expect(w.emitted("deleted")).toEqual([["C:\\dir\\a.png"]]);
    expect(w.emitted("close")).toBeTruthy();
  });

  it("delete without confirmation deletes immediately", async () => {
    settings.general.confirmDelete = false;
    const w = open();
    await item(w, "Delete").trigger("click");
    await flushPromises();
    expect(w.find(".confirm-pop").exists()).toBe(false);
    expect(invokeMock).toHaveBeenCalledWith("delete_file", { path: "C:\\dir\\a.png" });
    expect(w.emitted("deleted")).toEqual([["C:\\dir\\a.png"]]);
  });

  it("rename emits rename and closes", async () => {
    const w = open();
    await item(w, "Rename").trigger("click");
    expect(w.emitted("rename")).toHaveLength(1);
    expect(w.emitted("close")).toBeTruthy();
  });

  it("closes on outside pointerdown and Escape", async () => {
    const w = open();
    window.dispatchEvent(new Event("pointerdown"));
    expect(w.emitted("close")).toHaveLength(1);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(w.emitted("close")).toHaveLength(2);
    w.unmount();
  });

  it("a press or Escape during a pending delete neither closes nor loses deleted", async () => {
    settings.general.confirmDelete = false;
    let finish!: () => void;
    invokeMock.mockImplementation(() => new Promise<void>((r) => (finish = r)));
    const w = open();
    await item(w, "Delete").trigger("click");
    window.dispatchEvent(new Event("pointerdown"));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(w.emitted("close")).toBeUndefined();
    finish();
    await flushPromises();
    expect(w.emitted("deleted")).toEqual([["C:\\dir\\a.png"]]);
    expect(w.emitted("close")).toHaveLength(1);
  });

  it("a menu opened near the window edge is pulled back inside it", async () => {
    // jsdom has no layout: give the menu and the pill a real size
    const w0 = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;
    const h0 = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { get: () => 150, configurable: true });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { get: () => 120, configurable: true });
    vi.stubGlobal("innerWidth", 1024);
    vi.stubGlobal("innerHeight", 768);
    try {
      const w = mount(FileMenu, {
        props: { x: 1000, y: 700, path: "C:\\dir\\a.png", name: "a.png", kind: "file", pinned: false },
      });
      await flushPromises();
      const style = (sel: string) => (w.find(sel).element as HTMLElement).style;
      expect(style(".context-menu").left).toBe("870px");
      expect(style(".context-menu").top).toBe("644px");
      // the delete pill takes the same place and is kept inside too
      await item(w, "Delete").trigger("click");
      await flushPromises();
      expect(style(".confirm-pop").left).toBe("870px");
      expect(style(".confirm-pop").top).toBe("644px");
      // a menu with room stays where it was opened
      await w.setProps({ x: 10, y: 20 });
      await flushPromises();
      expect(style(".confirm-pop").left).toBe("10px");
      expect(style(".confirm-pop").top).toBe("20px");
    } finally {
      Object.defineProperty(HTMLElement.prototype, "offsetWidth", w0);
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", h0);
      vi.unstubAllGlobals();
    }
  });
});
