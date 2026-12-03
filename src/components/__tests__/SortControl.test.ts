import { describe, it, expect, afterEach } from "vitest";
import { mount, enableAutoUnmount } from "@vue/test-utils";
import SortControl from "../SortControl.vue";
import type { SortMode } from "../../composables/sortOrder";

enableAutoUnmount(afterEach);

function open(modelValue: SortMode = "az") {
  return mount(SortControl, { props: { modelValue }, attachTo: document.body });
}

describe("SortControl", () => {
  it("closed, it reads Sort By: and the current order, with nothing to pick", () => {
    const w = open();
    expect(w.find(".sort-label").text()).toBe("Sort By:");
    expect(w.find(".sort-value").text()).toBe("A-Z");
    expect(w.find(".sort-value").attributes("aria-expanded")).toBe("false");
    expect(w.find(".sort-option").exists()).toBe(false);
  });

  it("the value opens a compartment with the other order, and picking it switches and closes", async () => {
    const w = open();
    await w.find(".sort-value").trigger("click");
    expect(w.find(".sort-value").attributes("aria-expanded")).toBe("true");
    expect(w.findAll(".sort-option").map((o) => o.text())).toEqual(["Most Recent"]);
    await w.find(".sort-option").trigger("click");
    expect(w.emitted("update:modelValue")).toEqual([["recent"]]);
    expect(w.find(".sort-option").exists()).toBe(false);
  });

  it("on most recent it offers a-z", async () => {
    const w = open("recent");
    expect(w.find(".sort-value").text()).toBe("Most Recent");
    await w.find(".sort-value").trigger("click");
    expect(w.find(".sort-option").text()).toBe("A-Z");
  });

  it("clicking the value again, escape, or a press elsewhere closes it with nothing picked", async () => {
    const w = open();
    await w.find(".sort-value").trigger("click");
    await w.find(".sort-value").trigger("click");
    expect(w.find(".sort-option").exists()).toBe(false);
    await w.find(".sort-value").trigger("click");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await w.vm.$nextTick();
    expect(w.find(".sort-option").exists()).toBe(false);
    await w.find(".sort-value").trigger("click");
    window.dispatchEvent(new PointerEvent("pointerdown"));
    await w.vm.$nextTick();
    expect(w.find(".sort-option").exists()).toBe(false);
    expect(w.emitted("update:modelValue")).toBeUndefined();
  });

  it("the compartment hangs from the value section", async () => {
    const w = open();
    await w.find(".sort-value").trigger("click");
    expect(w.find(".sort-value-wrap .sort-menu .sort-option").exists()).toBe(true);
    expect(w.classes()).toContain("open");
  });
});
