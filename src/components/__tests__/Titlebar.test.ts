import { describe, it, expect, vi } from "vitest";
import { mount } from "@vue/test-utils";

const minimize = vi.fn();
const toggleMaximize = vi.fn();
const close = vi.fn();
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ minimize, toggleMaximize, close }),
}));

import Titlebar from "../Titlebar.vue";

describe("Titlebar", () => {
  it("emits toggleSidebar from the sidebar button", async () => {
    const w = mount(Titlebar, { props: { sidebarOpen: true } });
    await w.find(".tb-sidebar").trigger("click");
    expect(w.emitted("toggleSidebar")).toHaveLength(1);
  });

  it("wires window controls", async () => {
    const w = mount(Titlebar, { props: { sidebarOpen: true } });
    await w.find(".tb-min").trigger("click");
    await w.find(".tb-max").trigger("click");
    await w.find(".tb-close").trigger("click");
    expect(minimize).toHaveBeenCalledOnce();
    expect(toggleMaximize).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it("locked disables the sidebar toggle, gear and close but not minimize or maximize", async () => {
    const w = mount(Titlebar, { props: { sidebarOpen: true, locked: true } });
    for (const c of [".tb-sidebar", ".tb-gear", ".tb-close"]) {
      expect(w.find(c).attributes("disabled")).toBeDefined();
      expect(w.find(c).attributes("inert")).toBeDefined();
    }
    for (const c of [".tb-min", ".tb-max"]) {
      expect(w.find(c).attributes("disabled")).toBeUndefined();
      expect(w.find(c).attributes("inert")).toBeUndefined();
    }
  });

  it("the file tree toggle is disabled while settings is open, the gear is not", async () => {
    const w = mount(Titlebar, { props: { sidebarOpen: true, settingsOpen: true } });
    expect(w.find(".tb-sidebar").attributes("disabled")).toBeDefined();
    expect(w.find(".tb-gear").attributes("disabled")).toBeUndefined();
    await w.setProps({ settingsOpen: false });
    expect(w.find(".tb-sidebar").attributes("disabled")).toBeUndefined();
  });

  it("back and forward are disabled while settings is open, home stays usable", async () => {
    const props = { sidebarOpen: true, canBack: true, canForward: true, canHome: true };
    const w = mount(Titlebar, { props: { ...props, settingsOpen: true } });
    for (const c of [".tb-back", ".tb-forward"]) {
      expect(w.find(c).attributes("disabled")).toBeDefined();
      expect(w.find(c).attributes("inert")).toBeDefined();
    }
    expect(w.find(".tb-home").attributes("disabled")).toBeUndefined();
    await w.find(".tb-home").trigger("click");
    expect(w.emitted("home")).toHaveLength(1);
    // with no home folder it is greyed out, settings open or not
    await w.setProps({ canHome: false });
    expect(w.find(".tb-home").attributes("disabled")).toBeDefined();
    await w.setProps({ settingsOpen: false, canHome: true });
    for (const c of [".tb-home", ".tb-back", ".tb-forward"]) {
      expect(w.find(c).attributes("disabled")).toBeUndefined();
    }
  });

  it("has a drag region", () => {
    const w = mount(Titlebar, { props: { sidebarOpen: true } });
    expect(w.find("[data-tauri-drag-region]").exists()).toBe(true);
  });

  it("orders brand, file tree toggle, gear, then the window controls", () => {
    const w = mount(Titlebar, { props: { sidebarOpen: true } });
    const names = ["tb-brand", "tb-sidebar", "tb-gear", "tb-controls"];
    const order = w
      .findAll(".tb-brand, .tb-sidebar, .tb-gear, .tb-controls")
      .map((n) => names.find((c) => n.classes().includes(c)));
    expect(order).toEqual(names);
  });

  it("the gear emits toggleSettings and shows active while open", async () => {
    const w = mount(Titlebar, { props: { sidebarOpen: true, settingsOpen: false } });
    expect(w.find(".tb-gear").classes()).not.toContain("active");
    expect(w.find(".tb-gear i").classes()).toContain("ph-gear");
    await w.find(".tb-gear").trigger("click");
    expect(w.emitted("toggleSettings")).toHaveLength(1);
    await w.setProps({ settingsOpen: true });
    expect(w.find(".tb-gear").classes()).toContain("active");
  });

  it("the nav buttons emit and disable from props", async () => {
    const w = mount(Titlebar, { props: { sidebarOpen: true, canBack: true, canForward: false, canHome: true } });
    await w.find(".tb-back").trigger("click");
    await w.find(".tb-home").trigger("click");
    expect(w.emitted("back")).toHaveLength(1);
    expect(w.emitted("home")).toHaveLength(1);
    expect(w.find(".tb-forward").attributes("disabled")).toBeDefined();
    expect(w.find(".tb-back").attributes("disabled")).toBeUndefined();
    expect(w.find(".tb-home i").classes()).toContain("ph-house");
    expect(w.find(".tb-back i").classes()).toContain("ph-arrow-left");
    expect(w.find(".tb-forward i").classes()).toContain("ph-arrow-right");
  });

  it("locked disables all three", () => {
    const w = mount(Titlebar, {
      props: { sidebarOpen: true, locked: true, canBack: true, canForward: true, canHome: true },
    });
    for (const c of [".tb-home", ".tb-back", ".tb-forward"]) {
      expect(w.find(c).attributes("disabled")).toBeDefined();
    }
  });

  it("order is gear, divider, home, back, forward", () => {
    const w = mount(Titlebar, { props: { sidebarOpen: true } });
    const names = ["tb-gear", "tb-sep", "tb-home", "tb-back", "tb-forward"];
    const order = w
      .findAll(names.map((n) => "." + n).join(", "))
      .map((n) => names.find((c) => n.classes().includes(c)));
    expect(order).toEqual(names);
  });
});
