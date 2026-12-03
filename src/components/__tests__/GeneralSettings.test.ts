import { describe, it, expect, beforeEach, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));

import GeneralSettings from "../settings/GeneralSettings.vue";
import { settings, loadSettings } from "../../composables/settings";
import { draft, openDraft } from "../../composables/settingsDraft";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";

const rowNamed = (w: ReturnType<typeof mount>, label: string) =>
  w.findAll(".setting-row").find((r) => r.find(".setting-label").text() === label)!;

describe("GeneralSettings", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    loadSettings();
    openDraft();
    vi.mocked(open).mockReset();
    vi.mocked(openUrl).mockClear();
  });

  it("renders the rows in order, without Default app off Windows", () => {
    const w = mount(GeneralSettings);
    expect(w.findAll(".setting-label").map((l) => l.text())).toEqual([
      "Show file tree at launch",
      "Offer to resume the last collage",
      "Wrap around at the end of a folder",
      "Show hidden files",
      "At launch, show",
      "Home folder",
      "Open the first file when opening a pin",
      "Purple folder tiles",
      "Confirm before moving to the Recycle Bin",
    ]);
  });

  it("describes launch and resume in plain app language", () => {
    const w = mount(GeneralSettings);
    expect(rowNamed(w, "At launch, show").find(".setting-desc").text()).toBe(
      "Applies the next time Omni starts. Opening a file directly takes priority.",
    );
    expect(rowNamed(w, "Offer to resume the last collage").find(".setting-desc").text()).toBe(
      "Shows a Resume button above the folder grid.",
    );
  });

  it("the launch select writes draft.general.launch", async () => {
    const w = mount(GeneralSettings);
    const sel = rowNamed(w, "At launch, show").find("select");
    expect(sel.findAll("option").map((o) => o.text())).toEqual(["Home folder", "Last folder", "Last file", "This PC"]);
    await sel.setValue("drives");
    expect(draft.general.launch).toBe("drives");
    expect(settings.general.launch).toBe("home");
  });

  it("Change… writes the picked home folder to the draft", async () => {
    vi.mocked(open).mockResolvedValue("D:\\Clips");
    const w = mount(GeneralSettings);
    const row = rowNamed(w, "Home folder");
    expect(row.text()).toContain("Not set");
    await row.find("button").trigger("click");
    await flushPromises();
    expect(open).toHaveBeenCalledWith({ directory: true, multiple: false });
    expect(draft.general.homeFolder).toBe("D:\\Clips");
    expect(settings.general.homeFolder).toBeNull();
    expect(row.text()).toContain("D:\\Clips");
  });

  it("a cancelled Change… keeps the home folder", async () => {
    draft.general.homeFolder = "D:\\Clips";
    vi.mocked(open).mockResolvedValue(null);
    const w = mount(GeneralSettings);
    await rowNamed(w, "Home folder").find("button").trigger("click");
    await flushPromises();
    expect(draft.general.homeFolder).toBe("D:\\Clips");
  });

  it("Set Default opens Windows default apps", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    const w = mount(GeneralSettings);
    const row = rowNamed(w, "Default app");
    const btn = row.find("button");
    expect(btn.text()).toBe("Set Default");
    await btn.trigger("click");
    expect(openUrl).toHaveBeenCalledWith("ms-settings:defaultapps");
  });

  it("the toggles write the draft, not the store", async () => {
    const w = mount(GeneralSettings);
    const switches = w.findAll("[role=switch]");
    expect(switches).toHaveLength(7);
    await switches[2].trigger("click");
    await switches[3].trigger("click");
    await switches[4].trigger("click");
    await switches[5].trigger("click");
    await switches[6].trigger("click");
    expect(draft.general.wrapAround).toBe(true);
    expect(draft.general.showHidden).toBe(true);
    expect(draft.general.openPinFirst).toBe(true);
    expect(draft.general.purpleFolders).toBe(true);
    expect(draft.general.confirmDelete).toBe(false);
    expect(settings.general.wrapAround).toBe(false);
    expect(settings.general.showHidden).toBe(false);
    expect(settings.general.openPinFirst).toBe(false);
    expect(settings.general.purpleFolders).toBe(false);
    expect(settings.general.confirmDelete).toBe(true);
  });
});
