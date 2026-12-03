<script setup lang="ts">
import { computed, inject, nextTick, onMounted, onUnmounted, ref, shallowReactive, shallowRef, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { TREE_KEY } from "../composables/treeContext";
import { cancel, cancelAll, requestThumb, type ThumbResult } from "../composables/thumbnails";
import { renamePath } from "../composables/fileActions";
import { settings } from "../composables/settings";
import { sortFiles, sortFolders } from "../composables/sortOrder";
import type { Location } from "../composables/history";
import type { DriveInfo, FolderSummary, MediaItem } from "../types";
import BrowseTile from "./BrowseTile.vue";
import FileMenu from "./FileMenu.vue";
import StageNavButton from "./StageNavButton.vue";
import SortControl from "./SortControl.vue";
import { keyHint } from "../composables/keymap";

const props = defineProps<{
  location: Location;
  drives: DriveInfo[];
  highlight: string | null;
  notice: string | null;
  resumeName: string | null;
  canBack?: boolean;
  canForward?: boolean;
}>();
const emit = defineEmits<{
  openFolder: [path: string];
  openFile: [path: string];
  resume: [];
  fileDeleted: [path: string];
  fileRenamed: [oldPath: string, newPath: string, newName: string];
  addToCollage: [path: string];
  back: [];
  forward: [];
}>();

const tree = inject(TREE_KEY)!;

type Entry =
  | { kind: "drive" | "folder"; path: string; name: string }
  | { kind: "file"; path: string; name: string; item: MediaItem };

const dir = computed(() => (props.location.kind === "folder" ? props.location.path : null));
const listing = computed(() => (dir.value ? tree.listing(dir.value) : null));

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}
const title = computed(() => (dir.value ? baseName(dir.value) : "This PC"));

// one item has no order to choose
const sortable = computed(() => {
  const l = listing.value;
  return !!l && l.folders.length + l.files.length >= 2;
});

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}
const counts = computed(() => {
  const l = listing.value;
  if (!l) return "";
  const parts: string[] = [];
  if (l.folders.length) parts.push(plural(l.folders.length, "folder"));
  if (l.files.length) parts.push(plural(l.files.length, "file"));
  return parts.join(" · ");
});

const folderEntries = computed<Entry[]>(() => {
  if (props.location.kind === "drives") return props.drives.map((d) => ({ kind: "drive", ...d }));
  const folders = listing.value?.folders ?? [];
  const mode = settings.general.sortBy;
  // most recent orders folders by their dates: a folder waits for its own,
  // since showing it a-z would only move it a moment later
  const shown = mode === "recent" ? folders.filter((f) => dated.value.has(f.path)) : folders;
  const latest = (p: string) => summaries.value.get(p)?.latest ?? null;
  return sortFolders(shown, mode, latest).map((f) => ({ kind: "folder", ...f }));
});
const fileEntries = computed<Entry[]>(() =>
  sortFiles(listing.value?.files ?? [], settings.general.sortBy).map((item) => ({
    kind: "file",
    path: item.path,
    name: item.name,
    item,
  })),
);
const entries = computed(() => [...folderEntries.value, ...fileEntries.value]);
const indexOf = computed(() => new Map(entries.value.map((e, i) => [e.path, i])));

// thumbnails, keyed by tile path. a missing key means not loaded yet
const thumbs = shallowReactive(new Map<string, ThumbResult | null>());
const requested = new Map<string, string>(); // tile path -> the item key asked for
const visible = new Set<string>();
const summaries = shallowRef(new Map<string, FolderSummary>());
// folders whose dates have been looked up, found or not, in this location
const dated = shallowRef(new Set<string>());
let gen = 0; // bumped per location so late results from the last one are dropped

function thumbItem(e: Entry): MediaItem | null {
  if (e.kind === "file") return e.item;
  if (e.kind === "folder") return summaries.value.get(e.path)?.cover ?? null;
  return null;
}

function want(path: string) {
  const i = indexOf.value.get(path);
  if (i === undefined) return;
  const item = thumbItem(entries.value[i]);
  if (!item) return;
  const key = `${item.path}|${item.size}|${item.mtime}`;
  if (requested.get(path) === key) return;
  requested.set(path, key);
  const g = gen;
  requestThumb(item).then((r) => {
    if (g === gen && requested.get(path) === key) thumbs.set(path, r);
  });
}

// a tile scrolled away before its thumbnail came: drop the queued job and
// forget the request so the tile asks again when it comes back
function unwant(path: string) {
  if (thumbs.has(path) || !requested.has(path)) return;
  const i = indexOf.value.get(path);
  const item = i === undefined ? null : thumbItem(entries.value[i]);
  requested.delete(path);
  if (item) cancel(item);
}

function thumbFor(e: Entry): ThumbResult | null | undefined {
  if (e.kind === "drive") return undefined;
  if (e.kind === "folder" && !summaries.value.get(e.path)?.cover) return undefined;
  return thumbs.get(e.path);
}

function countFor(e: Entry): number | null {
  return e.kind === "folder" ? (summaries.value.get(e.path)?.count ?? null) : null;
}

let summaryToken = 0;
async function fetchSummaries() {
  const paths = listing.value?.folders.map((f) => f.path) ?? [];
  const token = ++summaryToken;
  if (!paths.length) return;
  try {
    const list = await invoke<FolderSummary[]>("folder_summaries", {
      paths,
      showHidden: settings.general.showHidden,
    });
    if (token !== summaryToken) return;
    summaries.value = new Map(list.map((s) => [s.path, s]));
    dated.value = new Set([...dated.value, ...paths]);
    for (const p of visible) want(p);
  } catch {
    // no summaries: folders show as plain tiles, undated
    if (token === summaryToken) dated.value = new Set([...dated.value, ...paths]);
  }
}

// the roving tab stop, by path so it stays on its tile when the listing shifts
const focusPath = ref<string | null>(null);
const menu = ref<{ x: number; y: number; path: string; name: string; kind: "file" | "folder" } | null>(null);
const renaming = ref<{ path: string; name: string } | null>(null);

watch(
  () => dir.value ?? props.location.kind,
  () => {
    gen++;
    cancelAll();
    thumbs.clear();
    requested.clear();
    summaries.value = new Map();
    dated.value = new Set();
    focusPath.value = null;
    menu.value = null;
    renaming.value = null;
  },
);

// the listing may arrive after the location does, so this keys on the folders
watch(() => `${dir.value}\n${listing.value?.folders.map((f) => f.path).join("\n") ?? ""}`, fetchSummaries, {
  immediate: true,
});

const scroller = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | null = null;

function onIntersect(list: IntersectionObserverEntry[]) {
  for (const e of list) {
    const path = (e.target as HTMLElement).dataset.path;
    if (!path) continue;
    if (e.isIntersecting) {
      visible.add(path);
      want(path);
    } else {
      visible.delete(path);
      unwant(path);
    }
  }
}

function tileEls(): NodeListOf<HTMLElement> | [] {
  return scroller.value?.querySelectorAll<HTMLElement>(".tile") ?? [];
}

function observeTiles() {
  if (!observer) return;
  observer.disconnect();
  visible.clear();
  for (const el of tileEls()) observer.observe(el);
}
watch(entries, observeTiles, { flush: "post" });

const highlightIndex = computed(() => (props.highlight ? indexOf.value.get(props.highlight) : undefined));
function revealHighlight(i: number | undefined) {
  if (i === undefined) return;
  focusPath.value = props.highlight;
  tileEls()[i]?.scrollIntoView({ block: "nearest" });
}
// only a new highlight, a new folder, or the tile first appearing reveals it:
// a refresh that merely shifts its index must not pull the scroller away
watch(
  [() => props.highlight, dir, highlightIndex],
  ([h, d, i], [ph, pd, pi]) => {
    if (h !== ph || d !== pd || pi === undefined) revealHighlight(i);
  },
  { flush: "post" },
);

onMounted(() => {
  observer = new IntersectionObserver(onIntersect, { root: scroller.value, rootMargin: "200px" });
  observeTiles();
  revealHighlight(highlightIndex.value);
  window.addEventListener("focus", fetchSummaries);
});
onUnmounted(() => {
  observer?.disconnect();
  window.removeEventListener("focus", fetchSummaries);
  cancelAll();
});

function open(e: Entry) {
  if (e.kind === "file") emit("openFile", e.path);
  else emit("openFolder", e.path);
}

function onClick(e: Entry) {
  focusPath.value = e.path;
  open(e);
}

const rovingIndex = computed(() => (focusPath.value === null ? 0 : (indexOf.value.get(focusPath.value) ?? 0)));

// tiles in the first row of the grid holding tile i
function columnsAt(i: number): number {
  const grid = tileEls()[i]?.parentElement;
  if (!grid) return 1;
  const top = (grid.children[0] as HTMLElement).offsetTop;
  let n = 0;
  for (const t of grid.children) {
    if ((t as HTMLElement).offsetTop !== top) break;
    n++;
  }
  return Math.max(1, n);
}

function focusTile(i: number) {
  focusPath.value = entries.value[i].path;
  nextTick(() => tileEls()[i]?.focus());
}

function onKeydown(e: KeyboardEvent) {
  if (e.target instanceof HTMLInputElement) return;
  const path = (e.target as HTMLElement).closest<HTMLElement>(".tile")?.dataset.path;
  const i = path === undefined ? undefined : indexOf.value.get(path);
  if (i === undefined) return;
  const n = entries.value.length;
  let next: number;
  switch (e.key) {
    case "ArrowLeft":
      next = i - 1;
      break;
    case "ArrowRight":
      next = i + 1;
      break;
    case "ArrowUp":
      next = i - columnsAt(i);
      break;
    case "ArrowDown":
      next = i + columnsAt(i);
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = n - 1;
      break;
    case "Enter":
      e.preventDefault();
      open(entries.value[i]);
      return;
    default:
      return;
  }
  e.preventDefault();
  focusTile(Math.max(0, Math.min(n - 1, next)));
}

function onContext(ev: MouseEvent, e: Entry) {
  if (e.kind === "drive") return;
  ev.preventDefault();
  menu.value = { x: ev.clientX, y: ev.clientY, path: e.path, name: e.name, kind: e.kind };
}

function closeMenu() {
  menu.value = null;
}

function startRename() {
  const m = menu.value;
  if (m) renaming.value = { path: m.path, name: m.name };
}

function cancelRename() {
  renaming.value = null;
}

async function commitRename(value: string) {
  const r = renaming.value;
  const folder = dir.value;
  renaming.value = null;
  if (!r || !folder) return;
  const newName = value.trim();
  if (!newName || newName === r.name) return;
  const newPath = await renamePath(r.path, newName);
  if (newPath === null) return;
  await tree.refresh(folder);
  emit("fileRenamed", r.path, newPath, newName);
}

function onDeleted(path: string) {
  if (dir.value) tree.refresh(dir.value);
  emit("fileDeleted", path);
}

function togglePin() {
  const m = menu.value;
  if (!m) return;
  if (tree.isPinned(m.path)) tree.removePin(m.path);
  else tree.addPin(m.path, m.name);
}

function collage() {
  const m = menu.value;
  if (m) emit("addToCollage", m.path);
}
</script>

<template>
  <div class="browse">
    <div class="browse-head">
      <div class="browse-title">
        <span class="browse-name">{{ title }}</span>
        <span v-if="counts" class="browse-counts">{{ counts }}</span>
      </div>
      <div class="browse-nav">
        <StageNavButton
          class="back-btn"
          icon="ph-arrow-left"
          :title="'Back' + keyHint('back')"
          :disabled="!canBack"
          @click="emit('back'); ($event.currentTarget as HTMLElement).blur()"
        />
        <StageNavButton
          class="forward-btn"
          icon="ph-arrow-right"
          :title="'Forward' + keyHint('forward')"
          :disabled="!canForward"
          @click="emit('forward'); ($event.currentTarget as HTMLElement).blur()"
        />
        <SortControl v-if="sortable" v-model="settings.general.sortBy" />
        <button v-if="resumeName" class="resume-btn" @click="emit('resume')">Resume {{ resumeName }}</button>
      </div>
    </div>
    <p v-if="notice" class="browse-notice">{{ notice }} <slot name="notice" /></p>
    <div ref="scroller" class="browse-scroller" @keydown="onKeydown">
      <div v-if="folderEntries.length" class="grid folder-grid">
        <BrowseTile
          v-for="(e, i) in folderEntries"
          :key="e.path"
          :data-path="e.path"
          :kind="e.kind"
          :name="e.name"
          :folder-name="title"
          :thumb="thumbFor(e)"
          :count="countFor(e)"
          :highlight="e.path === highlight"
          :focusable="i === rovingIndex"
          :renaming="false"
          @click="onClick(e)"
          @contextmenu="onContext($event, e)"
        />
      </div>
      <div v-if="fileEntries.length" class="grid file-grid">
        <BrowseTile
          v-for="(e, j) in fileEntries"
          :key="e.path"
          :data-path="e.path"
          kind="file"
          :name="e.name"
          :folder-name="title"
          :media-kind="e.kind === 'file' ? e.item.kind : undefined"
          :thumb="thumbFor(e)"
          :count="null"
          :highlight="e.path === highlight"
          :focusable="folderEntries.length + j === rovingIndex"
          :renaming="renaming?.path === e.path"
          @click="onClick(e)"
          @contextmenu="onContext($event, e)"
          @commit-rename="commitRename"
          @cancel-rename="cancelRename"
        />
      </div>
    </div>
    <FileMenu
      v-if="menu"
      :x="menu.x"
      :y="menu.y"
      :path="menu.path"
      :name="menu.name"
      :kind="menu.kind"
      :pinned="tree.isPinned(menu.path)"
      @close="closeMenu"
      @rename="startRename"
      @deleted="onDeleted"
      @toggle-pin="togglePin"
      @collage="collage"
    />
  </div>
</template>

<style scoped>
.browse {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
/* the same corner as the player's name and back arrow, so moving between a
   folder and a file leaves the arrow where it was */
.browse-head {
  padding: var(--stage-corner-top) 20px 10px var(--stage-corner-left);
  display: flex;
  flex-direction: column;
  gap: var(--stage-corner-gap);
}
.browse-title {
  height: var(--stage-name-line);
  line-height: var(--stage-name-line);
  display: flex;
  align-items: baseline;
  gap: 10px;
  white-space: nowrap;
}
.browse-nav {
  display: flex;
  align-items: center;
  gap: 4px;
}
.browse-name {
  font-size: 14px;
  color: var(--color-text);
}
.browse-counts {
  font-size: 12px;
  color: var(--color-neutral-600);
}
.resume-btn {
  margin-left: auto;
  padding: 4px 12px;
  border-radius: 7px;
  background: var(--color-accent);
  border: 1px solid var(--color-accent);
  color: #fff;
  font-family: var(--font-body);
  font-size: 12.5px;
  cursor: pointer;
}
.resume-btn:hover {
  background: var(--color-accent-600);
}
.browse-notice {
  margin: 0;
  padding: 0 20px 10px;
  font-size: 13px;
  color: var(--color-neutral-500);
}
.browse-scroller {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 20px 24px;
}
.grid {
  display: grid;
  align-content: start;
}
.folder-grid {
  grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
  gap: 16px 14px;
}
.file-grid {
  grid-template-columns: repeat(auto-fill, minmax(168px, 1fr));
  gap: 18px 14px;
}
.folder-grid + .file-grid {
  margin-top: 22px;
}
</style>
