import { computed, ref, watch } from "vue";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { watch as watchDir, type UnwatchFn } from "@tauri-apps/plugin-fs";
import type { DirListing, MediaItem, ScanResult } from "../types";
import { parentDir } from "./pathUtils";
import { settings } from "./settings";
import { sortFiles } from "./sortOrder";

const WATCH_DEBOUNCE_MS = 600;

export function useMediaList() {
  const items = ref<MediaItem[]>([]);
  const currentIndex = ref(0);
  const error = ref<string | null>(null);
  const current = computed<MediaItem | null>(
    () => items.value[currentIndex.value] ?? null,
  );

  // every list arrives newest first from the backend; it is put in the app's
  // order here, and the viewer stays on keepPath (or falls back to a slot)
  function setItems(list: MediaItem[], keepPath: string | undefined, fallback: number) {
    items.value = sortFiles(list, settings.general.sortBy);
    const found = keepPath ? items.value.findIndex((it) => it.path === keepPath) : -1;
    currentIndex.value = found >= 0 ? found : Math.max(0, Math.min(fallback, items.value.length - 1));
  }
  watch(
    () => settings.general.sortBy,
    () => setItems(items.value, current.value?.path, currentIndex.value),
  );

  async function openFile(path: string) {
    try {
      const result = await invoke<ScanResult>("scan_media", {
        path,
        showHidden: settings.general.showHidden,
      });
      setItems(result.items, result.items[result.startIndex]?.path, 0);
      error.value = null;
      watchFolder(parentDir(path));
    } catch (e) {
      items.value = [];
      currentIndex.value = 0;
      error.value = String(e);
    }
  }

  // the open file's folder is watched so clips recorded mid-session join
  // the next/prev list; the current file is re-found by path so the viewer
  // stays put. if it vanished, the next-older file slides into its slot,
  // matching removeItem
  let watched: { dir: string; unwatch: Promise<UnwatchFn> } | null = null;

  async function resync() {
    if (!watched) return;
    const dir = watched.dir;
    const curPath = current.value?.path;
    const showHidden = settings.general.showHidden;
    if (curPath) {
      // the scan keeps the open file listed even when hidden; it only fails
      // when the file is gone, and then the listing below re-finds a neighbor
      try {
        const result = await invoke<ScanResult>("scan_media", { path: curPath, showHidden });
        if (watched?.dir !== dir) return;
        setItems(result.items, result.items[result.startIndex]?.path, 0);
        return;
      } catch {
        // fall through to the listing
      }
    }
    let listing: DirListing;
    try {
      listing = await invoke<DirListing>("read_dir_entries", { path: dir, showHidden });
    } catch {
      return; // folder unreadable right now: keep the list as it was
    }
    if (watched?.dir !== dir) return; // user moved on during the read
    // read_dir_entries lists collages for the sidebar; they are not viewer media
    const files = listing.files.filter((it) => it.kind !== "collage");
    setItems(files, curPath, currentIndex.value);
  }

  function watchFolder(dir: string) {
    if (watched?.dir === dir) return;
    watched?.unwatch.then((u) => u()).catch(() => {});
    const unwatch = watchDir(dir, () => resync(), {
      recursive: false,
      delayMs: WATCH_DEBOUNCE_MS,
    });
    unwatch.catch(() => {}); // unwatchable folder: focus resync still works
    watched = { dir, unwatch };
  }

  function jumpTo(index: number) {
    if (index >= 0 && index < items.value.length) {
      currentIndex.value = index;
    }
  }

  const hasPrev = computed(() =>
    settings.general.wrapAround ? items.value.length > 1 : currentIndex.value > 0,
  );
  const hasNext = computed(() =>
    settings.general.wrapAround
      ? items.value.length > 1
      : currentIndex.value < items.value.length - 1,
  );

  function step(delta: 1 | -1) {
    const n = items.value.length;
    if (n < 2) return;
    if (settings.general.wrapAround) jumpTo((currentIndex.value + delta + n) % n);
    else jumpTo(currentIndex.value + delta);
  }

  function next() {
    step(1);
  }

  function prev() {
    step(-1);
  }

  function removeItem(path: string) {
    const i = items.value.findIndex((it) => it.path === path);
    if (i === -1) return;
    items.value.splice(i, 1);
    // keep the index pointing at a real item; the file after the removed
    // one slides into its slot, so only clamp at the tail
    if (currentIndex.value > i || currentIndex.value >= items.value.length) {
      currentIndex.value = Math.max(0, Math.min(currentIndex.value - 1, items.value.length - 1));
    }
  }

  function renameItem(oldPath: string, newPath: string, newName: string) {
    const it = items.value.find((x) => x.path === oldPath);
    if (!it) return;
    it.path = newPath;
    it.name = newName;
    // under a-z a new name can mean a new place
    setItems(items.value, current.value?.path, currentIndex.value);
  }

  // preload immediate image neighbors for instant flipping; large 4k
  // screenshots make preloading beyond +-1 too expensive, and videos
  // must never be preloaded
  watch([items, currentIndex], () => {
    for (const offset of [-1, 1]) {
      const neighbor = items.value[currentIndex.value + offset];
      if (neighbor?.kind === "image") {
        new Image().src = convertFileSrc(neighbor.path);
      }
    }
  });

  return {
    items,
    currentIndex,
    current,
    error,
    hasPrev,
    hasNext,
    openFile,
    next,
    prev,
    jumpTo,
    removeItem,
    renameItem,
    resync,
  };
}
