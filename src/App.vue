<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { getMatches } from "@tauri-apps/plugin-cli";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { message } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { exists } from "@tauri-apps/plugin-fs";
import Titlebar from "./components/Titlebar.vue";
import Viewer from "./components/Viewer.vue";
import Sidebar from "./components/Sidebar.vue";
import SettingsModal from "./components/settings/SettingsModal.vue";
import { settings } from "./composables/settings";
import { dirty as settingsDirty } from "./composables/settingsDraft";
import { settingsBlocked } from "./components/settings/settingsState";
import { useMediaList } from "./composables/useMediaList";
import { useKeyboard } from "./composables/useKeyboard";
import { parentDir } from "./composables/pathUtils";
import { extOf } from "./composables/useImageSave";
import { emptyDoc, readCollage, COLLAGE_EXT } from "./composables/collageFile";
import type { Command } from "./composables/keymap";
import type { AppAction, CollageDoc, ViewerAction } from "./types";

// loaded on first entry so the viewer's startup never pays for the wall
const CollageWall = defineAsyncComponent(() => import("./components/CollageWall.vue"));

const list = useMediaList();
const viewer = ref<InstanceType<typeof Viewer> | null>(null);
const sidebar = ref<InstanceType<typeof Sidebar> | null>(null);
const sidebarOpen = ref(settings.general.sidebarAtLaunch);
const settingsOpen = ref(false);
const settingsModal = ref<InstanceType<typeof SettingsModal> | null>(null);

// closing through the gear asks about pending edits; the modal answers false on stay
async function toggleSettings() {
  if (!settingsOpen.value) {
    settingsOpen.value = true;
    return;
  }
  const ok = await (settingsModal.value?.requestClose() ?? Promise.resolve(true));
  if (ok) settingsOpen.value = false;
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
// a folder to show in the tree at launch when no file is reopened
const pendingFolder = ref<string | null>(null);
// set the moment the user opens anything, so a slow reopen never overrides them
let userOpened = false;

// only pictures and videos reach list.current, so collages are never recorded
watch(
  () => list.current.value?.path,
  (p) => {
    if (!p) return;
    pendingFolder.value = null;
    try {
      localStorage.setItem(LAST_FILE_KEY, p);
    } catch {
      // storage unavailable: nothing to reopen next time
    }
  },
);

async function reopenLast() {
  const mode = settings.general.launch;
  if (mode !== "file" && mode !== "folder") return;
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(LAST_FILE_KEY);
  } catch {
    return;
  }
  if (!stored || extOf(stored) === COLLAGE_EXT) return;
  const taken = () => userOpened || list.current.value !== null || collageOpen.value;
  try {
    if (mode === "file") {
      const there = await exists(stored);
      if (taken()) return;
      if (there) {
        await list.openFile(stored);
        return;
      }
    }
    // the file is gone or only the folder was asked for: land in the folder
    const dir = parentDir(stored);
    const dirThere = await exists(dir);
    if (taken()) return;
    if (dirThere) pendingFolder.value = dir;
  } catch {
    // fs unavailable: start empty
  }
}
// the sidebar highlights the wall's selected item while the wall is open
const wallSelected = ref<string | null>(null);
watch(collageInit, (init) => {
  wallSelected.value = null;
  if (init) pendingFolder.value = null;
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
    sidebar.value?.reloadOpen();
    list.resync();
  },
);

const currentFolder = computed(() =>
  list.current.value ? parentDir(list.current.value.path) : null,
);

function applyApp(action: AppAction) {
  if (collageOpen.value) return;
  if (action.type === "prevFile") list.prev();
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
  () => (collageOpen.value ? "collage" : (list.current.value?.kind ?? null)),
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
    // the inline error only shows on the empty screen
    if (collageOpen.value || list.current.value) await message(text, { title: "Couldn't open collage", kind: "error" });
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
  if (last) await list.openFile(last);
  return true;
}

async function onWallExit(lastPath: string | null) {
  if (!(await askWallToLeave(false))) return;
  collageInit.value = null;
  collageStatus.value = "";
  if (lastPath) list.openFile(lastPath);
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
  collageError.value = null;
  await list.openFile(path);
}

function onAddToCollage(path: string) {
  if (collageOpen.value) {
    wall.value?.addPaths([path]);
    return;
  }
  const cur = list.current.value;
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
  window.addEventListener("focus", () => list.resync());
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
  if (!userOpened && !list.current.value && !collageOpen.value) await reopenLast();
  if (!list.current.value && !collageOpen.value) checkResume();
});

function openDefaultApps() {
  openUrl("ms-settings:defaultapps").catch(() => {});
}

function onClipSaved(path: string) {
  list.openFile(path);
  sidebar.value?.refreshDir(parentDir(path));
}

// the viewer confirms beside its trash icon; by the time this runs the user said yes
async function deleteCurrent() {
  const cur = list.current.value;
  if (!cur) return;
  try {
    await invoke("delete_file", { path: cur.path });
    list.removeItem(cur.path);
    sidebar.value?.refreshDir(parentDir(cur.path));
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
      @toggle-sidebar="sidebarOpen = !sidebarOpen"
      @toggle-settings="toggleSettings"
    />
    <div class="body-row">
      <Sidebar
        v-if="sidebarOpen"
        ref="sidebar"
        :inert="settingsOpen || undefined"
        :current-path="collageOpen ? wallSelected : (list.current.value?.path ?? null)"
        :current-folder="currentFolder"
        :reveal-folder="pendingFolder"
        @folder-revealed="pendingFolder = null"
        @open-file="openFile"
        @add-to-collage="onAddToCollage"
        @file-deleted="list.removeItem"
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
          v-else-if="list.current.value"
          ref="viewer"
          :item="list.current.value"
          :has-prev="list.hasPrev.value"
          :has-next="list.hasNext.value"
          :show-name="sidebarOpen"
          @delete-file="deleteCurrent"
          @clip-saved="onClipSaved"
          @collage="enterCollage([list.current.value.path])"
          @navigate="applyApp({ type: $event === -1 ? 'prevFile' : 'nextFile' })"
        />
        <div v-else class="empty">
          <p v-if="collageError" class="error-text">{{ collageError }}</p>
          <p v-else-if="list.error.value" class="error-text">{{ list.error.value }}</p>
          <p v-else class="empty-hint">No file open. Open one to begin.</p>
          <button v-if="resumePath && settings.general.offerResume" class="resume-btn" @click="openCollage(resumePath)">
            Resume {{ resumeName() }}
          </button>
          <button
            class="settings-btn"
            title="Choose default apps in Windows Settings"
            @click="openDefaultApps"
          >
            Set Default
          </button>
        </div>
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
.empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 2rem;
  text-align: center;
}
.empty-hint {
  color: var(--color-neutral-600);
  max-width: 48ch;
}
.error-text {
  color: #d66;
}
.settings-btn {
  /* anchored to the stage corner, not the centered text column */
  position: absolute;
  right: 14px;
  bottom: 14px;
  background: transparent;
  color: var(--color-accent);
  border: 1px solid var(--color-accent);
  border-radius: 8px;
  padding: 0.4rem 0.9rem;
  cursor: pointer;
  font-family: var(--font-body);
}
.settings-btn:hover {
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
}
.resume-btn {
  margin-top: 14px;
  padding: 0.45rem 1rem;
  border-radius: 8px;
  background: var(--color-accent);
  border: 1px solid var(--color-accent);
  color: #fff;
  cursor: pointer;
  font-family: var(--font-body);
}
.resume-btn:hover {
  background: var(--color-accent-600);
}
</style>
