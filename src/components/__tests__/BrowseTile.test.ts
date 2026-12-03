import { describe, it, expect } from "vitest";
import { nextTick } from "vue";
import { mount } from "@vue/test-utils";
import BrowseTile from "../BrowseTile.vue";
import { settings } from "../../composables/settings";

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

  it("folder tiles are grey unless the purple setting is on, and files never change", async () => {
    const folder = mount(BrowseTile, { props: { ...base, kind: "folder", name: "Goals", count: 3, thumb: undefined } });
    const file = mount(BrowseTile, { props: { ...base, kind: "file", mediaKind: "video", thumb: undefined } });
    expect(folder.find(".cover").classes()).not.toContain("purple");
    settings.general.purpleFolders = true;
    await nextTick();
    expect(folder.find(".cover").classes()).toContain("purple");
    expect(file.find(".purple").exists()).toBe(false);
    settings.general.purpleFolders = false;
  });

  it("an empty folder shows no count chip", () => {
    const w = mount(BrowseTile, { props: { ...base, kind: "folder", name: "Empty", count: 0, thumb: undefined } });
    expect(w.find(".count").exists()).toBe(false);
    expect(w.find(".ph-folder").exists()).toBe(true);
  });
});
