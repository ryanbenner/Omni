import { computed, ref, watch as vueWatch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { watch as watchDir, type UnwatchFn } from "@tauri-apps/plugin-fs";
import type { DirListing, DriveInfo, MediaKind, Pin } from "../types";
import { ancestorDirs, displayLabel } from "./pathUtils";
import { settings } from "./settings";
import { sortFiles } from "./sortOrder";

export interface TreeRow {
  path: string;
  name: string;
  label: string;
  kind: "drive" | "folder" | "file";
  mediaKind?: MediaKind;
  mtime?: number;
  size?: number;
  depth: number;
  guides: number;
  open: boolean;
  selected: boolean;
}

interface NodeState {
  open: boolean;
  listing: DirListing | null;
}

// fs events for one folder are coalesced into a single re-read
const WATCH_DEBOUNCE_MS = 600;

const PINS_KEY = "mv-pins";

function loadPins(): Pin[] {
  try {
    const raw = localStorage.getItem(PINS_KEY);
    if (!raw) return [];
    return (JSON.parse(raw) as Pin[]).map((p) => ({ ...p, count: p.count ?? 0 }));
  } catch {
    return [];
  }
}

function storePins(pins: Pin[]) {
  try {
    localStorage.setItem(PINS_KEY, JSON.stringify(pins));
  } catch {
    // storage unavailable: pins just do not persist
  }
}

export function useFileTree(openFile: (path: string) => void) {
  const roots = ref<DriveInfo[]>([]);
  const nodes = ref(new Map<string, NodeState>());
  const currentPath = ref<string | null>(null);
  const pins = ref<Pin[]>([]);
  const version = ref(0); // bumped on any node mutation so rows recompute
  const viewDir = ref<string | null>(null); // the folder the grid shows
  const missing = new Set<string>(); // folders whose last read failed

  function node(path: string): NodeState {
    let n = nodes.value.get(path);
    if (!n) {
      n = { open: false, listing: null };
      nodes.value.set(path, n);
    }
    return n;
  }

  // always hits the disk: a folder collapsed and re-expanded later must
  // show what was added while it was closed
  async function load(path: string) {
    const n = node(path);
    try {
      n.listing = await invoke<DirListing>("read_dir_entries", {
        path,
        showHidden: settings.general.showHidden,
      });
      missing.delete(path);
    } catch {
      n.listing = { folders: [], files: [] };
      missing.add(path);
    }
    version.value++;
  }

  async function init() {
    try {
      roots.value = await invoke<DriveInfo[]>("list_drives");
    } catch {
      roots.value = [];
    }
    pins.value = loadPins();
    for (const p of pins.value) refreshPinCount(p.path);
    version.value++;
  }

  async function toggle(path: string) {
    const n = node(path);
    if (!n.open) await load(path);
    else closeInside(path);
    n.open = !n.open;
    version.value++;
  }

  // everything open inside a folder closes with it, so reopening starts clean
  function closeInside(path: string) {
    const sep = path.includes("\\") ? "\\" : "/";
    const prefix = path.endsWith(sep) ? path : path + sep;
    for (const [p, n] of nodes.value) if (p !== path && p.startsWith(prefix)) n.open = false;
  }

  // expands each dir in order
  async function expandDirs(dirs: string[]) {
    for (const dir of dirs) {
      const n = node(dir);
      if (!n.open) {
        await load(dir);
        n.open = true;
      }
    }
    version.value++;
  }

  async function reveal(filePath: string) {
    await expandDirs(ancestorDirs(filePath));
  }

  // the folder itself opens too: used at launch when no file is open
  async function revealDir(dir: string) {
    await expandDirs([...ancestorDirs(dir), dir]);
  }

  function listing(dir: string): DirListing | null {
    void version.value;
    return nodes.value.get(dir)?.listing ?? null;
  }

  function isMissing(dir: string): boolean {
    void version.value;
    return missing.has(dir);
  }

  // each setView/navigateTo takes a generation; one overtaken by a newer call
  // while it awaits a read drops its result, so the tree never lands on a
  // folder the grid has already left
  let viewGen = 0;

  async function setView(dir: string | null) {
    await applyView(dir, ++viewGen);
  }

  async function applyView(dir: string | null, gen: number) {
    // a folder whose read failed is read again: it may be back
    if (dir && (!node(dir).listing || missing.has(dir))) await load(dir);
    if (gen !== viewGen) return;
    viewDir.value = dir;
    version.value++;
  }

  // a folder and everything above it, the path the tree has open to reach it
  function chain(dir: string): string[] {
    return [...ancestorDirs(dir), dir];
  }

  // the tree follows the grid: opens the way to dir, closes the folders the
  // move left behind (and their insides), leaves anything else alone
  async function navigateTo(dir: string, from: string | null) {
    const gen = ++viewGen;
    for (const d of chain(dir)) {
      const n = node(d);
      if (n.open && !missing.has(d)) continue;
      await load(d);
      if (gen !== viewGen) return;
      n.open = true;
    }
    version.value++;
    if (from) {
      const keep = new Set(chain(dir));
      for (const p of chain(from)) {
        if (keep.has(p)) continue;
        closeInside(p);
        const n = nodes.value.get(p);
        if (n) n.open = false;
      }
    }
    await applyView(dir, gen);
  }

  function setCurrent(path: string | null) {
    currentPath.value = path;
  }

  async function refreshPinCount(path: string) {
    try {
      const listing = await invoke<DirListing>("read_dir_entries", {
        path,
        showHidden: settings.general.showHidden,
      });
      const pin = pins.value.find((p) => p.path === path);
      if (pin) {
        pin.count = listing.files.length;
        storePins(pins.value);
      }
    } catch {
      // unreadable pin keeps its stale count
    }
  }

  async function addPin(path: string, name: string) {
    if (pins.value.some((p) => p.path === path)) return;
    pins.value.push({ path, name, count: 0 });
    storePins(pins.value);
    await refreshPinCount(path);
  }

  function removePin(path: string) {
    pins.value = pins.value.filter((p) => p.path !== path);
    storePins(pins.value);
  }

  // `to` is an insertion slot in the current order (0..length), the way a
  // drag indicator between rows reads; the slots on either side of the
  // dragged row leave the order unchanged
  function movePin(from: number, to: number) {
    if (to === from || to === from + 1) return;
    const next = pins.value.slice();
    const [pin] = next.splice(from, 1);
    next.splice(to > from ? to - 1 : to, 0, pin);
    pins.value = next;
    storePins(pins.value);
  }

  function isPinned(path: string): boolean {
    return pins.value.some((p) => p.path === path);
  }

  function collapseAll() {
    for (const n of nodes.value.values()) n.open = false;
  }

  // a pin is a clean workspace: everything else closes, then the chain from
  // the drive down to the pinned folder opens so its parents can stack.
  // clicking an open pin closes the whole tree, unless it is the folder the
  // grid is showing: that one just re-tidies.
  // returns whether the pin ended up open
  async function pinClick(pin: Pin): Promise<boolean> {
    const wasOpen = node(pin.path).open && pin.path !== viewDir.value;
    collapseAll();
    if (wasOpen) {
      version.value++;
      return false;
    }
    await revealDir(pin.path);
    refreshPinCount(pin.path);
    return true;
  }

  // re-read a directory after something inside it changed
  async function refresh(dirPath: string) {
    if (nodes.value.get(dirPath)?.open || dirPath === viewDir.value) await load(dirPath);
    if (isPinned(dirPath)) refreshPinCount(dirPath);
    version.value++;
  }

  // the os watches exactly the folders on screen: every expanded node plus
  // every pin (so counts stay live while collapsed) plus the folder the grid
  // shows. collapsed folders need
  // no watcher because expanding always re-reads.
  const watched = new Map<string, Promise<UnwatchFn>>();
  const wanted = computed(() => {
    void version.value;
    const set = new Set(pins.value.map((p) => p.path));
    for (const [path, n] of nodes.value) if (n.open) set.add(path);
    if (viewDir.value) set.add(viewDir.value);
    return set;
  });
  function reconcileWatchers() {
    for (const path of wanted.value) {
      if (watched.has(path)) continue;
      const p = watchDir(path, () => refresh(path), {
        recursive: false,
        delayMs: WATCH_DEBOUNCE_MS,
      });
      // unwatchable (permissions, network volume): resync covers it
      p.catch(() => watched.delete(path));
      watched.set(path, p);
    }
    for (const [path, p] of watched) {
      if (wanted.value.has(path)) continue;
      watched.delete(path);
      p.then((unwatch) => unwatch()).catch(() => {});
    }
  }
  vueWatch(wanted, reconcileWatchers, { flush: "sync" });

  // re-read everything watched, for when the window regains focus
  async function resync() {
    await Promise.all([...watched.keys()].map(refresh));
  }

  function walk(path: string, name: string, kind: "drive" | "folder", depth: number, out: TreeRow[]) {
    const n = node(path);
    out.push({
      path,
      name,
      label: name,
      kind,
      depth,
      guides: depth,
      open: n.open,
      selected: path === viewDir.value && currentPath.value === null,
    });
    if (!n.open || !n.listing) return;
    for (const f of n.listing.folders) {
      walk(f.path, f.name, "folder", depth + 1, out);
    }
    // folders keep the backend's a-z, like explorer's side pane; files follow the app's order
    for (const file of sortFiles(n.listing.files, settings.general.sortBy)) {
      out.push({
        path: file.path,
        name: file.name,
        label: displayLabel(file.name, true),
        kind: "file",
        mediaKind: file.kind,
        mtime: file.mtime,
        size: file.size,
        depth: depth + 1,
        guides: depth,
        open: false,
        selected: file.path === currentPath.value,
      });
    }
  }

  const rows = computed<TreeRow[]>(() => {
    void version.value;
    void currentPath.value;
    void viewDir.value;
    const out: TreeRow[] = [];
    for (const d of roots.value) walk(d.path, d.name, "drive", 0, out);
    return out;
  });

  return {
    rows,
    roots,
    viewDir,
    setView,
    listing,
    isMissing,
    navigateTo,
    pins,
    init,
    toggle,
    reveal,
    revealDir,
    setCurrent,
    addPin,
    removePin,
    movePin,
    isPinned,
    pinClick,
    refresh,
    resync,
    openFile,
  };
}
