import { describe, it, expect, vi, beforeEach } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...a: unknown[]) => invokeMock(...a),
  convertFileSrc: (p: string) => `asset://${p}`,
}));
vi.mock("@tauri-apps/plugin-fs", () => ({ readFile: vi.fn() }));
vi.mock("../pdfDocument", () => ({ openPdf: vi.fn() }));

import { requestThumb, cancel, cancelAll, __resetThumbsForTests } from "../thumbnails";
import type { MediaItem } from "../../types";

const vid = (n: number): MediaItem => ({ path: `C:/v/${n}.mp4`, kind: "video", name: `${n}.mp4`, mtime: 1, size: 10 }) as MediaItem;

let resolvers: ((v: unknown) => void)[] = [];
beforeEach(() => {
  __resetThumbsForTests();
  resolvers = [];
  invokeMock.mockReset();
  invokeMock.mockImplementation(() => new Promise((r) => resolvers.push(r)));
});
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("thumbnail queue", () => {
  it("never runs more than two at once", async () => {
    for (let i = 0; i < 5; i++) void requestThumb(vid(i));
    await tick();
    expect(invokeMock).toHaveBeenCalledTimes(2);
    resolvers[0]({ file: "C:/c/a.jpg", duration: 3 });
    await tick();
    expect(invokeMock).toHaveBeenCalledTimes(3);
  });

  it("the same file is only asked once", async () => {
    const a = requestThumb(vid(1));
    const b = requestThumb(vid(1));
    await tick();
    expect(invokeMock).toHaveBeenCalledTimes(1);
    resolvers[0]({ file: "C:/c/a.jpg", duration: 3 });
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).toEqual({ src: "asset://C:/c/a.jpg", duration: 3 });
    expect(rb).toBe(ra);
  });

  it("a failed thumbnail resolves null and is not retried", async () => {
    const p = requestThumb(vid(1));
    await tick();
    resolvers[0](null);
    expect(await p).toBeNull();
    expect(await requestThumb(vid(1))).toBeNull();
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it("a rejected invoke resolves null but a later visit retries", async () => {
    invokeMock.mockImplementationOnce(() => Promise.reject("boom"));
    expect(await requestThumb(vid(1))).toBeNull();
    void requestThumb(vid(1));
    await tick();
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it("cancelAll drops pending requests", async () => {
    const ps = [0, 1, 2, 3].map((i) => requestThumb(vid(i)));
    await tick();
    cancelAll();
    expect(await ps[2]).toBeNull();
    expect(await ps[3]).toBeNull();
    resolvers[0](null);
    resolvers[1](null);
    await tick();
    expect(invokeMock).toHaveBeenCalledTimes(2);
    void requestThumb(vid(2));
    await tick();
    expect(invokeMock).toHaveBeenCalledTimes(3);
  });

  it("cancel drops one queued request and leaves running jobs alone", async () => {
    const ps = [0, 1, 2, 3].map((i) => requestThumb(vid(i)));
    await tick();
    cancel(vid(2));
    cancel(vid(0)); // already running, so no effect
    expect(await ps[2]).toBeNull();
    resolvers[0]({ file: "C:/c/0.jpg", duration: 1 });
    expect(await ps[0]).toEqual({ src: "asset://C:/c/0.jpg", duration: 1 });
    await tick();
    // the freed slot went to 3, not the cancelled 2
    expect(invokeMock).toHaveBeenCalledTimes(3);
    expect(invokeMock.mock.calls[2][1]).toMatchObject({ path: "C:/v/3.mp4" });
    // the memo entry is gone, so asking again queues it fresh
    void requestThumb(vid(2));
    await tick();
    resolvers[1](null);
    await tick();
    expect(invokeMock).toHaveBeenCalledTimes(4);
    expect(invokeMock.mock.calls[3][1]).toMatchObject({ path: "C:/v/2.mp4" });
  });

  it("collages resolve null without invoking", async () => {
    const item = { ...vid(1), kind: "collage" } as MediaItem;
    expect(await requestThumb(item)).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
