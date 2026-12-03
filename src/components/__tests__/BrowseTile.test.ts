import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import BrowseTile from "../BrowseTile.vue";

const base = {
  name: "a.mp4",
  folderName: "Clips",
  count: null,
  highlight: false,
  focusable: true,
  renaming: false,
};

describe("BrowseTile", () => {
  it("a file thumbnail that fails to load falls back to the type icon", async () => {
    const w = mount(BrowseTile, {
      props: { ...base, kind: "file", mediaKind: "video", thumb: { src: "asset://gone.jpg", duration: 5 } },
    });
    await w.find("img").trigger("error");
    expect(w.find("img").exists()).toBe(false);
    expect(w.find(".ph-film-slate").exists()).toBe(true);
    // a new thumbnail gets its own chance
    await w.setProps({ thumb: { src: "asset://new.jpg", duration: 5 } });
    expect(w.find("img").attributes("src")).toBe("asset://new.jpg");
  });

  it("a folder cover that fails to load falls back to the folder icon", async () => {
    const w = mount(BrowseTile, {
      props: { ...base, kind: "folder", name: "Goals", count: 3, thumb: { src: "asset://gone.jpg", duration: null } },
    });
    await w.find("img").trigger("error");
    expect(w.find("img").exists()).toBe(false);
    expect(w.find(".ph-folder").exists()).toBe(true);
  });

  it("an empty folder shows no count chip", () => {
    const w = mount(BrowseTile, { props: { ...base, kind: "folder", name: "Empty", count: 0, thumb: undefined } });
    expect(w.find(".count").exists()).toBe(false);
    expect(w.find(".ph-folder").exists()).toBe(true);
  });
});
