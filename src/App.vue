<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, provide, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { getMatches } from "@tauri-apps/plugin-cli";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { message } from "@tauri-apps/plugin-dialog";
import { exists } from "@tauri-apps/plugin-fs";
import Titlebar from "./components/Titlebar.vue";
import Viewer from "./components/Viewer.vue";
import Sidebar from "./components/Sidebar.vue";
import BrowseView from "./components/BrowseView.vue";
import FirstRun from "./components/FirstRun.vue";
import SettingsModal from "./components/settings/SettingsModal.vue";
import { settings } from "./composables/settings";
import { dirty as settingsDirty } from "./composables/settingsDraft";
import { settingsBlocked } from "./components/settings/settingsState";
import { useMediaList } from "./composables/useMediaList";
import { useFileTree } from "./composables/useFileTree";
import { TREE_KEY } from "./composables/treeContext";
import { createHistory, sameLocation, type Location } from "./composables/history";
import { useKeyboard } from "./composables/useKeyboard";
import { parentDir } from "./composables/pathUtils";
import { extOf } from "./composables/useImageSave";
import { emptyDoc, readCollage, COLLAGE_EXT } from "./composables/collageFile";
import type { Command } from "./composables/keymap";
import type { AppAction, CollageDoc, ViewerAction } from "./types";

// loaded on first entry so the viewer's startup never pays for the wall
const CollageWall = defineAsyncComponent(() => import("./components/CollageWall.vue"));

const list = useMediaList();
// the tree's listings and watchers live here so the grid works with the tree hidden
const tree = useFileTree((p) => openFile(p));
tree.init();
provide(TREE_KEY, tree);
const nav = createHistory();
const viewer = ref<InstanceType<typeof Viewer> | null>(null);
const sidebarOpen = ref(settings.general.sidebarAtLaunch);
const sidebar = ref<InstanceType<typeof Sidebar> | null>(null);
const settingsOpen = ref(false);
const settingsModal = ref<InstanceType<typeof SettingsModal> | null>(null);

// closing asks about pending edits; the modal answers false on stay
async function closeSettings(): Promise<boolean> {
  if (!settingsOpen.value) return true;
  const ok = await (settingsModal.value?.requestClose() ?? Promise.resolve(true));
  if (ok) settingsOpen.value = false;
  return ok;
}
async function toggleSettings() {
  if (!settingsOpen.value) {
    settingsOpen.value = true;
    return;
  }
  await closeSettings();
}

interface WallHandle {
  addPaths(paths: string[]): Promise<void>;
  requestLeave(closing: boolean): Promise<boolean>;
  handleAction(a: ViewerAction): boolean;
  isDirty(): boolean;
  lastPath(): string | null;
}
const wall = ref<WallHandle | null>(null);
const collageInit = ref<{ doc: CollageDoc; path: string | null; seedPaths?: string[] } | null>(null);
const collageOpen = computed(() => collageInit.value !== null);
const collageStatus = ref("");
const collageError = ref<string | null>(null);
const LAST_COLLAGE_KEY = "mv-last-collage";
const resumePath = ref<string | null>(null);

const LAST_FILE_KEY = "mv-last-file";
const LAST_FOLDER_KEY = "mv-last-folder";
// set the moment the user opens anything, so a slow reopen never overrides them
let userOpened = false;

// ---- navigation ----

// a file shows once the list holds it; until then the stage stays black
const viewing = computed(() => {
  const loc = nav.current.value;
  return loc?.kind === "file" && list.current.value?.path === loc.path;
});
// with no history yet, the drives stand in
const browseLocation = computed<Location>(() => nav.current.value ?? { kind: "drives" });
// the tile to outline after backing out of its file
const highlight = ref<string | null>(null);
// why the file just dropped from history could not be shown
const lostFileError = ref<string | null>(null);
// launch had no home folder to open: unset shows the first-run prompt, missing
// shows the drives with a way to choose again. both hold until the user goes somewhere
const homeState = ref<"unset" | "missing" | null>(null);
const showFirstRun = computed(() => homeState.value === "unset" && nav.current.value === null);
const homeMissing = computed(
  () => homeState.value === "missing" && nav.current.value === null && !collageError.value,
);

const notice = computed(() => {
  if (collageError.value) return collageError.value;
  if (homeMissing.value) return "Home folder not found";
  const loc = browseLocation.value;
  if (loc.kind === "folder" && tree.isMissing(loc.path)) return "Folder not found";
  return lostFileError.value;
});

function folderOf(loc: Location | null): string | null {
  if (!loc || loc.kind === "drives") return null;
  return loc.kind === "folder" ? loc.path : parentDir(loc.path);
}

function beginMove() {
  highlight.value = null;
  lostFileError.value = null;
  collageError.value = null;
}

// brings the tree, grid and viewer to nav.current. `from` is the location
// just left, so the tree closes the folders the move left behind
async function show(from: Location | null) {
  const loc = nav.current.value;
  if (!loc || loc.kind === "drives") {
    tree.setCurrent(null);
    await tree.setView(null);
    return;
  }
  if (loc.kind === "folder") {
    tree.setCurrent(null);
    await tree.navigateTo(loc.path, folderOf(from));
    return;
  }
  const dir = parentDir(loc.path);
  tree.setCurrent(loc.path);
  // the viewer never waits on the tree
  if (tree.viewDir.value !== dir) tree.navigateTo(dir, folderOf(from));
  await list.openFile(loc.path);
  if (!sameLocation(nav.current.value, loc)) return; // moved on meanwhile
  const p = list.current.value?.path;
  if (!p) dropLostFile();
  else if (p !== loc.path) nav.replace({ kind: "file", path: p });
}

// the open file is gone (deleted, or it failed to open): back to its folder
function dropLostFile() {
  const from = nav.current.value;
  highlight.value = null;
  lostFileError.value = list.error.value;
  nav.removeCurrent();
  show(from);
}

async function goFolder(path: string) {
  const from = nav.current.value;
  beginMove();
  nav.push({ kind: "folder", path });
  await show(from);
}

async function goFile(path: string) {
  const from = nav.current.value;
  beginMove();
  nav.openFile(path);
  await show(from);
}

// back, forward and home leave the wall through its unsaved-changes prompt
async function closeWall(): Promise<boolean> {
  if (!collageOpen.value) return true;
  if (!(await askWallToLeave(false))) return false;
  collageInit.value = null;
  collageStatus.value = "";
  return true;
}

async function travel(dir: "back" | "forward") {
  if (dir === "forward" ? !nav.canForward.value : !nav.canBack.value && !collageOpen.value) return;
  if (collageOpen.value) {
    if (!(await closeWall())) return;
    // the wall is not a step: back returns to where it was entered from
    if (dir === "back") {
      beginMove();
      await show(null);
      return;
    }
  }
  const from = nav.current.value;
  const loc = dir === "back" ? nav.back() : nav.forward();
  if (!loc) return;
  beginMove();
  if (from?.kind === "file" && loc.kind === "folder" && parentDir(from.path) === loc.path) {
    highlight.value = from.path;
  }
  await show(from);
}

async function goHome() {
  const home = settings.general.homeFolder;
  if (!home || !(await closeSettings()) || !(await closeWall())) return;
  await goFolder(home);
  // home heads the tree, as a pin does; unless a newer move overtook it
  if (tree.viewDir.value === home) sidebar.value?.snapToTop(home);
}

// prev/next, deletes and renames move the list inside the open file's folder;
// the history entry follows so back still lands on the folder
watch(
  () => list.current.value?.path,
  (p, old) => {
    const loc = nav.current.value;
    if (loc?.kind !== "file" || old !== loc.path) return;
    if (!p) dropLostFile();
    else if (p !== loc.path) nav.replace({ kind: "file", path: p });
  },
);

// only pictures and videos reach the viewer, so collages are never recorded
watch(
  () => (viewing.value ? list.current.value!.path : null),
  (p) => {
    if (!p) return;
    try {
      localStorage.setItem(LAST_FILE_KEY, p);
    } catch {
      // storage unavailable: nothing to reopen next time
    }
  },
);

// ending on the drives saves nothing new
watch(nav.current, (loc) => {
  const dir = folderOf(loc);
  if (!dir) return;
  try {
    localStorage.setItem(LAST_FOLDER_KEY, dir);
  } catch {
    // storage unavailable: no last folder next time
  }
});

// the mouse's side buttons: 3 is back, 4 is forward
function onMouseDown(e: MouseEvent) {
  if (e.button === 3 || e.button === 4) e.preventDefault();
}
function onMouseUp(e: MouseEvent) {
  if (settingsOpen.value) return;
  if (e.button === 3) travel("back");
  else if (e.button === 4) travel("forward");
}

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage unavailable: nothing saved
  }
}

async function present(path: string): Promise<boolean> {
  try {
    return await exists(path);
  } catch {
    return false; // fs unavailable: treat as gone
  }
}

// each check is async, so whatever the user opened meanwhile wins
const taken = () => userOpened || nav.current.value !== null || list.current.value !== null || collageOpen.value;

async function launch() {
  const mode = settings.general.launch;
  if (mode === "drives") return;
  if (mode === "file") {
    const file = stored(LAST_FILE_KEY);
    if (file && extOf(file) !== COLLAGE_EXT) {
      if (await present(file)) {
        if (!taken()) await goFile(file);
        return;
      }
      // the file is gone: land in its folder
      const dir = parentDir(file);
      if (await present(dir)) {
        if (!taken()) await goFolder(dir);
        return;
      }
    }
  } else if (mode === "folder") {
    const dir = stored(LAST_FOLDER_KEY);
    if (dir && (await present(dir))) {
      if (!taken()) await goFolder(dir);
      return;
    }
  }
  await launchHome();
}

async function launchHome() {
  const home = settings.general.homeFolder;
  const there = home !== null && (await present(home));
  if (taken()) return;
  if (there) await goFolder(home!);
  else homeState.value = home === null ? "unset" : "missing";
}

async function chooseHome(path: string) {
  homeState.value = null;
  settings.general.homeFolder = path;
  await goFolder(path);
}
// the sidebar highlights the wall's selected item while the wall is open
const wallSelected = ref<string | null>(null);
watch(collageInit, () => {
  wallSelected.value = null;
});

// settings close first so the unsaved-changes dialog is never hidden under them
async function askWallToLeave(closing: boolean): Promise<boolean> {
  if (!wall.value) return true;
  settingsOpen.value = false;
  return wall.value.requestLeave(closing);
}

watch(
  () => settings.general.showHidden,
  () => {
    tree.resync();
    list.resync();
  },
);

const currentFolder = computed(() => folderOf(nav.current.value));
const sidebarFile = computed(() => (nav.current.value?.kind === "file" ? nav.current.value.path : null));

function applyApp(action: AppAction) {
  if (collageOpen.value) return;
  if (action.type === "back" || action.type === "forward") travel(action.type);
  else if (action.type === "prevFile") list.prev();
  else if (action.type === "nextFile") list.next();
}

function onCommand(cmd: Command) {
  if (cmd.target === "app") {
    applyApp(cmd.action);
    return;
  }
  if (cmd.action.type === "exitCollage") {
    leaveCollage();
    return;
  }
  if (cmd.action.type === "enterCollage") {
    enterCollage(list.current.value ? [list.current.value.path] : []);
    return;
  }
  const stage = collageOpen.value ? wall.value : viewer.value;
  stage?.handleAction(cmd.action);
}

useKeyboard(
  () => (collageOpen.value ? "collage" : viewing.value ? list.current.value!.kind : "browse"),
  onCommand,
  () => !settingsOpen.value,
);

// ---- collage mode ----

function enterCollage(seedPaths: string[]) {
  userOpened = true;
  collageError.value = null;
  collageInit.value = { doc: emptyDoc(), path: null, seedPaths };
}

// read first so a bad file never costs the current stage, dirty or not
async function openCollage(path: string) {
  userOpened = true;
  let doc: CollageDoc;
  try {
    doc = await readCollage(path);
  } catch (e) {
    const text = `Couldn't open ${path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1)}: ${e instanceof Error ? e.message : e}`;
    // the inline error only shows on the browse screen
    if (collageOpen.value || nav.current.value?.kind === "file" || showFirstRun.value) await message(text, { title: "Couldn't open collage", kind: "error" });
    else collageError.value = text;
    return;
  }
  if (!(await askWallToLeave(false))) return;
  collageError.value = null;
  collageInit.value = { doc, path };
}

// null first so the sidebar re-reveals even when the path is unchanged
async function revealInSidebar(path: string) {
  wallSelected.value = null;
  await nextTick();
  wallSelected.value = path;
}

// a wall that has not mounted yet has nothing to lose
async function leaveCollage(): Promise<boolean> {
  if (!(await askWallToLeave(false))) return false;
  const last = wall.value?.lastPath() ?? null;
  collageInit.value = null;
  collageStatus.value = "";
  if (last) await goFile(last);
  return true;
}

async function onWallExit(lastPath: string | null) {
  if (!(await askWallToLeave(false))) return;
  collageInit.value = null;
  collageStatus.value = "";
  if (lastPath) goFile(lastPath);
}

async function openFile(path: string) {
  userOpened = true;
  const ext = extOf(path);
  if (ext === COLLAGE_EXT) {
    await openCollage(path);
    return;
  }
  if (collageOpen.value) {
    // videos and pdfs have no place on the wall, so they leave it
    const leavesWall = ["mp4", "mkv", "mov", "pdf"].includes(ext);
    if (!leavesWall) {
      await wall.value?.addPaths([path]);
      return;
    }
    if (!(await askWallToLeave(false))) return;
    collageInit.value = null;
    collageStatus.value = "";
  }
  await goFile(path);
}

function onAddToCollage(path: string) {
  if (collageOpen.value) {
    wall.value?.addPaths([path]);
    return;
  }
  const cur = viewing.value ? list.current.value : null;
  const seed = cur && cur.kind === "image" && cur.path !== path ? [cur.path, path] : [path];
  enterCollage(seed);
}

function resumeName(): string {
  const p = resumePath.value ?? "";
  return p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1);
}

async function checkResume() {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(LAST_COLLAGE_KEY);
  } catch {
    return;
  }
  if (!stored) return;
  try {
    if (await exists(stored)) resumePath.value = stored;
  } catch {
    // fs unavailable: no resume offer
  }
}

function pathFromArgv(argv: string[]): string | null {
  // argv[0] is the exe; first remaining non-flag arg is the file
  const arg = argv.slice(1).find((a) => !a.startsWith("-"));
  return arg ?? null;
}

onMounted(async () => {
  window.addEventListener("focus", () => {
    list.resync();
    // the open tree resyncs itself; a hidden one still feeds the grid
    if (!sidebarOpen.value) tree.resync();
  });
  window.addEventListener("mousedown", onMouseDown);
  window.addEventListener("mouseup", onMouseUp);
  getCurrentWindow().onCloseRequested(async (e) => {
    // a settings prompt is waiting on an answer; nothing else may proceed
    if (settingsBlocked.value) {
      e.preventDefault();
      return;
    }
    // pending settings edits ask first; the collage's own unsaved check follows
    const pendingEdits = settingsOpen.value && settingsDirty.value;
    if (!pendingEdits && !wall.value?.isDirty()) return;
    e.preventDefault();
    if (pendingEdits && !(await settingsModal.value!.requestClose())) return;
    settingsOpen.value = false;
    if (wall.value?.isDirty() && !(await askWallToLeave(true))) return;
    await getCurrentWindow().destroy();
  });
  await listen<string[]>("single-instance", async (e) => {
    const path = pathFromArgv(e.payload);
    if (path) {
      if (settingsOpen.value && settingsDirty.value && !(await settingsModal.value!.requestClose())) return;
      settingsOpen.value = false;
      openFile(path);
    }
  });
  try {
    const matches = await getMatches();
    const fileArg = matches.args.file;
    if (fileArg && typeof fileArg.value === "string") {
      await openFile(fileArg.value);
    }
  } catch {
    // cli plugin unavailable (e.g. dev on mac without args); stay on empty state
  }
  if (!userOpened && !list.current.value && !collageOpen.value) await launch();
  if (!list.current.value && !collageOpen.value) checkResume();
});

onUnmounted(() => {
  window.removeEventListener("mousedown", onMouseDown);
  window.removeEventListener("mouseup", onMouseUp);
});

// a deleted folder can't be shown or opened: the view steps up to its parent
// in place of it, and a pin to it goes
async function onPathDeleted(path: string) {
  list.removeItem(path);
  if (tree.isPinned(path)) tree.removePin(path);
  const from = nav.current.value;
  if (from?.kind !== "folder" || from.path !== path) return;
  beginMove();
  nav.replace({ kind: "folder", path: parentDir(path) });
  await show(from);
}

function onClipSaved(path: string) {
  list.openFile(path);
  tree.refresh(parentDir(path));
}

// the viewer confirms beside its trash icon; by the time this runs the user said yes
async function deleteCurrent() {
  const cur = list.current.value;
  if (!cur) return;
  try {
    await invoke("delete_file", { path: cur.path });
    list.removeItem(cur.path);
    tree.refresh(parentDir(cur.path));
  } catch (e) {
    await message(String(e), { title: "Delete failed", kind: "error" });
  }
}

defineExpose({ openFile, enterCollage });
</script>

<template>
  <main class="app">
    <Titlebar
      :sidebar-open="sidebarOpen"
      :settings-open="settingsOpen"
      :locked="settingsBlocked"
      :subtitle="collageOpen ? collageStatus : undefined"
      :can-back="collageOpen || nav.canBack.value"
      :can-forward="nav.canForward.value"
      :can-home="settings.general.homeFolder !== null"
      @toggle-sidebar="sidebarOpen = !sidebarOpen"
      @toggle-settings="toggleSettings"
      @home="goHome"
      @back="travel('back')"
      @forward="travel('forward')"
    />
    <div class="body-row">
      <Sidebar
        v-if="sidebarOpen"
        ref="sidebar"
        :inert="settingsOpen || undefined"
        :current-path="collageOpen ? wallSelected : sidebarFile"
        :current-folder="currentFolder"
        :browsing="!collageOpen"
        @open-folder="goFolder"
        @open-file="openFile"
        @add-to-collage="onAddToCollage"
        @file-deleted="onPathDeleted"
        @file-renamed="list.renameItem"
      />
      <div class="stage" :inert="settingsOpen || undefined">
        <CollageWall
          v-if="collageInit"
          ref="wall"
          :init="collageInit"
          @exit="onWallExit"
          @status="collageStatus = $event"
          @selected="wallSelected = $event"
          @reveal="revealInSidebar"
        />
        <Viewer
          v-else-if="viewing"
          ref="viewer"
          :item="list.current.value!"
          :has-prev="list.hasPrev.value"
          :has-next="list.hasNext.value"
          @delete-file="deleteCurrent"
          @clip-saved="onClipSaved"
          @collage="enterCollage([list.current.value!.path])"
          @navigate="applyApp({ type: $event === -1 ? 'prevFile' : 'nextFile' })"
          @back="travel('back')"
        />
        <FirstRun v-else-if="showFirstRun" @chosen="chooseHome" @drives="homeState = null" />
        <BrowseView
          v-else-if="nav.current.value?.kind !== 'file'"
          :location="browseLocation"
          :drives="tree.roots.value"
          :highlight="highlight"
          :notice="notice"
          :resume-name="resumePath && settings.general.offerResume ? resumeName() : null"
          :can-back="nav.canBack.value"
          :can-forward="nav.canForward.value"
          @back="travel('back')"
          @forward="travel('forward')"
          @open-folder="goFolder"
          @open-file="openFile"
          @resume="openCollage(resumePath!)"
          @file-deleted="onPathDeleted"
          @file-renamed="list.renameItem"
          @add-to-collage="onAddToCollage"
        >
          <template v-if="homeMissing" #notice>
            <FirstRun compact @chosen="chooseHome" />
          </template>
        </BrowseView>
      </div>
      <SettingsModal v-if="settingsOpen" ref="settingsModal" @close="settingsOpen = false" />
    </div>
  </main>
</template>

<style>
.app {
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: var(--color-bg);
}
.body-row {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
}
.stage {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: #0a0b0c;
}
</style>
