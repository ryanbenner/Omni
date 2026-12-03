import { describe, it, expect, vi } from "vitest";
import { mount } from "@vue/test-utils";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (p: string) => `asset://${p}`,
}));
vi.mock("@tauri-apps/plugin-fs", () => ({
  readFile: vi.fn(() => Promise.resolve(new Uint8Array())),
  writeFile: vi.fn(),
  rename: vi.fn(),
}));
vi.mock("../../composables/pdfDocument", () => ({
  openPdf: vi.fn(() =>
    Promise.resolve({
      pageCount: 1,
      pageSize: () => Promise.resolve({ w: 612, h: 792 }),
      render: () => ({ done: Promise.resolve(), cancel() {} }),
      release() {},
      close: () => Promise.resolve(),
    }),
  ),
}));

import Viewer from "../Viewer.vue";
import type { MediaItem } from "../../types";

const videoItem: MediaItem = {
  path: "/f/a.mp4",
  kind: "video",
  name: "a.mp4",
  mtime: 1,
  size: 0,
};
const imageItem: MediaItem = {
  path: "/f/b.jpg",
  kind: "image",
  name: "b.jpg",
  mtime: 2,
  size: 0,
};
const pdfItem: MediaItem = {
  path: "/f/c.pdf",
  kind: "pdf",
  name: "c.pdf",
  mtime: 3,
  size: 0,
};

describe("Viewer", () => {
  it("renders VideoPlayer for videos", () => {
    const w = mount(Viewer, { props: { item: videoItem } });
    expect(w.find("video").exists()).toBe(true);
    expect(w.find("img").exists()).toBe(false);
  });

  it("renders ImageViewer for images", () => {
    const w = mount(Viewer, { props: { item: imageItem } });
    expect(w.find("img").exists()).toBe(true);
    expect(w.find("video").exists()).toBe(false);
  });

  it("forwards handleAction to the mounted child", () => {
    const w = mount(Viewer, { props: { item: imageItem } });
    const exposed = w.vm as unknown as {
      handleAction: (a: { type: string }) => boolean;
    };
    expect(exposed.handleAction({ type: "rotate" })).toBe(true);
    expect(exposed.handleAction({ type: "playPause" })).toBe(false);
  });

  it("shows nav arrows on videos and bubbles navigate", async () => {
    const w = mount(Viewer, { props: { item: videoItem, hasPrev: true, hasNext: false } });
    const prev = w.find(".nav-arrow.nav-prev");
    const next = w.find(".nav-arrow.nav-next");
    expect(prev.exists()).toBe(true);
    expect(next.attributes("disabled")).toBeDefined();
    await prev.trigger("click");
    expect(w.emitted("navigate")).toEqual([[-1]]);
  });

  it("shows nav arrows on images and bubbles navigate", async () => {
    const w = mount(Viewer, { props: { item: imageItem, hasPrev: false, hasNext: true } });
    const prev = w.find(".nav-arrow.nav-prev");
    const next = w.find(".nav-arrow.nav-next");
    expect(prev.attributes("disabled")).toBeDefined();
    expect(next.attributes("disabled")).toBeUndefined();
    await next.trigger("click");
    expect(w.emitted("navigate")).toEqual([[1]]);
  });

  it("forwards back from the child", async () => {
    for (const item of [videoItem, imageItem]) {
      const w = mount(Viewer, { props: { item } });
      await w.find(".back-btn").trigger("click");
      expect(w.emitted("back")).toEqual([[]]);
    }
  });

  it("renders the async PdfViewer for pdfs and forwards its actions", async () => {
    const w = mount(Viewer, { props: { item: pdfItem, hasPrev: true } });
    // the async component's dynamic import needs real wall-clock time to
    // transform on first load, not just microtask ticks, so poll for it
    await vi.waitFor(() => expect(w.find(".pdf-viewer").exists()).toBe(true));
    expect(w.find("img").exists()).toBe(false);
    const exposed = w.vm as unknown as { handleAction: (a: { type: string; pages?: number }) => boolean };
    expect(exposed.handleAction({ type: "pageStep", pages: 1 })).toBe(true);
    expect(exposed.handleAction({ type: "rotate" })).toBe(false);
    await w.find(".nav-arrow.nav-prev").trigger("click");
    expect(w.emitted("navigate")).toEqual([[-1]]);
  });
});
