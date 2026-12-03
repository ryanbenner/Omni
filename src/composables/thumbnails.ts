import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { readFile } from "@tauri-apps/plugin-fs";
import type { MediaItem } from "../types";

export interface ThumbResult {
  src: string;
  duration: number | null;
}

export const MAX_JOBS = 2;
const THUMB_W = 320;

interface Job {
  key: string;
  item: MediaItem;
  resolve: (r: ThumbResult | null) => void;
}

const memo = new Map<string, Promise<ThumbResult | null>>();
let pending: Job[] = [];
let running = 0;

async function renderPdf(path: string): Promise<ThumbResult | null> {
  // lazy so pdf.js stays out of the startup chunk
  const { openPdf } = await import("./pdfDocument");
  const handle = await openPdf(await readFile(path));
  try {
    const size = await handle.pageSize(1);
    const scale = THUMB_W / size.w;
    const canvas = document.createElement("canvas");
    await handle.render(1, canvas, { scale, x: 0, y: 0, w: THUMB_W, h: size.h * scale }, 1).done;
    return { src: canvas.toDataURL("image/jpeg", 0.8), duration: null };
  } finally {
    await handle.close();
  }
}

async function generate(item: MediaItem): Promise<ThumbResult | null> {
  if (item.kind === "pdf") return renderPdf(item.path);
  const r = await invoke<{ file: string; duration: number | null } | null>("thumbnail", {
    path: item.path,
    size: item.size,
    mtime: item.mtime,
  });
  return r ? { src: convertFileSrc(r.file), duration: r.duration } : null;
}

function pump() {
  while (running < MAX_JOBS && pending.length) {
    const job = pending.shift()!;
    running++;
    generate(job.item)
      .catch(() => {
        // a failure isn't remembered, so a later visit retries
        memo.delete(job.key);
        return null;
      })
      .then((r) => {
        running--;
        job.resolve(r);
        pump();
      });
  }
}

const keyOf = (item: MediaItem) => `${item.path}|${item.size}|${item.mtime}`;

export function requestThumb(item: MediaItem): Promise<ThumbResult | null> {
  if (item.kind === "collage") return Promise.resolve(null);
  const key = keyOf(item);
  const hit = memo.get(key);
  if (hit) return hit;
  const p = new Promise<ThumbResult | null>((resolve) => pending.push({ key, item, resolve }));
  memo.set(key, p);
  pump();
  return p;
}

// drops a job that hasn't started; one already running is left to finish
export function cancel(item: MediaItem): void {
  const key = keyOf(item);
  const i = pending.findIndex((j) => j.key === key);
  if (i < 0) return;
  const [job] = pending.splice(i, 1);
  memo.delete(key);
  job.resolve(null);
}

export function cancelAll(): void {
  const dropped = pending;
  pending = [];
  for (const job of dropped) {
    memo.delete(job.key);
    job.resolve(null);
  }
}

export function __resetThumbsForTests(): void {
  memo.clear();
  pending = [];
  running = 0;
}
