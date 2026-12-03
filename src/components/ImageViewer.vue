<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import { convertFileSrc } from "@tauri-apps/api/core";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import type { MediaItem, ViewerAction } from "../types";
import { useImageTransform } from "../composables/useImageTransform";
import { ENCODABLE, canSave, extOf, saveAsName, saveRotated } from "../composables/useImageSave";
import { parentDir, sepOf } from "../composables/pathUtils";
import { settings } from "../composables/settings";
import { keyHint } from "../composables/keymap";
import { onEscape } from "../composables/dialogStack";

const props = defineProps<{ item: MediaItem; hasPrev?: boolean; hasNext?: boolean }>();
const emit = defineEmits<{ navigate: [dir: -1 | 1]; collage: []; deleteFile: []; back: [] }>();

function navClick(dir: -1 | 1, e: MouseEvent) {
  emit("navigate", dir);
  (e.currentTarget as HTMLElement).blur();
}

const cacheBust = ref(0);
const saveMsg = ref<string | null>(null);
let msgTimer = 0;

function flash(msg: string) {
  saveMsg.value = msg;
  clearTimeout(msgTimer);
  msgTimer = window.setTimeout(() => (saveMsg.value = null), 4000);
}

const src = computed(() => {
  const url = convertFileSrc(props.item.path);
  return cacheBust.value ? `${url}?v=${cacheBust.value}` : url;
});
const failed = ref(false);
const t = useImageTransform();
const container = ref<HTMLElement | null>(null);

const zoomPct = computed(() => Math.round(t.scale.value * 100) + "%");

watch(src, () => {
  failed.value = false;
  t.reset();
  t.rotation.value = 0;
  menu.value = null;
});

const ZOOM_STEPS = { fine: 1.05, normal: 1.1, coarse: 1.2 } as const;
const zoomStep = computed(() => ZOOM_STEPS[settings.image.zoomStep]);

function onWheel(e: WheelEvent) {
  e.preventDefault();
  t.zoomBy(e.deltaY < 0 ? zoomStep.value : 1 / zoomStep.value);
}

const dragging = ref(false);
let lastX = 0;
let lastY = 0;

const menu = ref<{ x: number; y: number } | null>(null);

function onContextMenu(e: MouseEvent) {
  e.preventDefault();
  menu.value = { x: e.clientX, y: e.clientY };
}

function resetView() {
  t.reset();
  t.rotation.value = 0;
  menu.value = null;
}

const saveEnabled = computed(() =>
  canSave(extOf(props.item.name), t.rotation.value),
);

async function doSave() {
  menu.value = null;
  if (!saveEnabled.value) return;
  try {
    await saveRotated(props.item.path, props.item.path, t.rotation.value);
    t.rotation.value = 0;
    cacheBust.value++;
    flash("Saved");
  } catch (e) {
    flash("Save failed: " + e);
  }
}

async function doSaveAs() {
  menu.value = null;
  try {
    const srcExt = extOf(props.item.name);
    const outExt = ENCODABLE.includes(srcExt) ? srcExt : "png";
    const dest = await saveDialog({
      defaultPath:
        parentDir(props.item.path) + sepOf(props.item.path) + saveAsName(props.item.name),
      filters: [{ name: outExt.toUpperCase() + " image", extensions: [outExt] }],
    });
    if (!dest) return;
    await saveRotated(props.item.path, dest, t.rotation.value);
    if (dest === props.item.path) {
      t.rotation.value = 0;
      cacheBust.value++;
    }
    flash("Saved to " + dest);
  } catch (e) {
    flash("Save failed: " + e);
  }
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else container.value?.requestFullscreen();
}

function onPointerDown(e: PointerEvent) {
  if (menu.value) {
    // any click outside the menu closes it without starting a drag
    menu.value = null;
    return;
  }
  if (e.button !== 0) return;
  dragging.value = true;
  lastX = e.clientX;
  lastY = e.clientY;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}

function onPointerMove(e: PointerEvent) {
  if (!dragging.value) return;
  t.panBy(e.clientX - lastX, e.clientY - lastY);
  lastX = e.clientX;
  lastY = e.clientY;
}

function onPointerUp() {
  dragging.value = false;
}

function handleAction(action: ViewerAction): boolean {
  switch (action.type) {
    case "rotate":
      t.rotate();
      return true;
    case "resetZoom":
    case "fit":
      // baseline css already fits the window, so both reset the transform
      t.reset();
      return true;
    case "enterCollage":
      emit("collage");
      return true;
    default:
      return false;
  }
}

// delete asks in a small popover above the trash icon; a press anywhere
// else or escape closes it with nothing done
const confirmOpen = ref(false);
let offConfirmEscape: (() => void) | null = null;
function closeConfirm() {
  confirmOpen.value = false;
  window.removeEventListener("pointerdown", closeConfirm);
  offConfirmEscape?.();
  offConfirmEscape = null;
}
function requestDelete() {
  if (!settings.general.confirmDelete) {
    emit("deleteFile");
    return;
  }
  confirmOpen.value = true;
  window.addEventListener("pointerdown", closeConfirm);
  offConfirmEscape = onEscape(closeConfirm);
}
function confirmDelete() {
  closeConfirm();
  emit("deleteFile");
}
// the pill swallows pointerdown so the context menu closes without the
// window listener; a press on any other pill button still closes the confirm
function onPillDown(e: PointerEvent) {
  menu.value = null;
  if (!(e.target as Element).closest(".confirm-wrap")) closeConfirm();
}
onUnmounted(closeConfirm);

defineExpose({ handleAction });
</script>

<template>
  <div
    ref="container"
    class="image-viewer"
    @wheel="onWheel"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @contextmenu="onContextMenu"
  >
    <button class="back-btn" title="Back to folder" @pointerdown.stop="menu = null" @click="emit('back')">
      <i class="ph ph-arrow-left" />
    </button>
    <div v-if="failed" class="image-error">
      <p>Couldn't display {{ item.name }}.</p>
      <p class="hint">
        If this is an HEIC photo, install "HEIF Image Extensions" from the
        Microsoft Store, then reopen the file.
      </p>
    </div>
    <img
      v-else
      :src="src"
      :style="t.style.value"
      class="image-el"
      draggable="false"
      @error="failed = true"
    />
    <button
      class="nav-arrow nav-prev"
      :disabled="!hasPrev"
      title="Previous file"
      @pointerdown.stop="menu = null"
      @click="navClick(-1, $event)"
    >
      <i class="ph ph-caret-left" />
    </button>
    <button
      class="nav-arrow nav-next"
      :disabled="!hasNext"
      title="Next file"
      @pointerdown.stop="menu = null"
      @click="navClick(1, $event)"
    >
      <i class="ph ph-caret-right" />
    </button>
    <div v-if="!failed" class="pill" @pointerdown.stop="onPillDown">
      <span class="confirm-wrap">
        <button class="pill-btn" data-tip="Delete file" @click="requestDelete">
          <i class="ph ph-trash" />
        </button>
        <div v-if="confirmOpen" class="confirm-pop">
          <span class="confirm-text">Are you sure?</span>
          <button class="btn-yes" @click="confirmDelete">Yes</button>
          <button class="btn-no" @click="closeConfirm">No</button>
        </div>
      </span>
      <span class="pill-div" />
      <button class="pill-btn" data-tip="Zoom out" @click="t.zoomBy(1 / zoomStep)">
        <i class="ph ph-magnifying-glass-minus" />
      </button>
      <span class="pill-pct">{{ zoomPct }}</span>
      <button class="pill-btn" data-tip="Zoom in" @click="t.zoomBy(zoomStep)">
        <i class="ph ph-magnifying-glass-plus" />
      </button>
      <span class="pill-div" />
      <button class="pill-btn" :data-tip="`Fit to window${keyHint('imageFit')}`" @click="t.reset()">
        <i class="ph ph-frame-corners" />
      </button>
      <button class="pill-btn" :data-tip="`Rotate${keyHint('imageRotate')}`" @click="t.rotate()">
        <i class="ph ph-arrow-clockwise" />
      </button>
      <button class="pill-btn" data-tip="Fullscreen" @click="toggleFullscreen">
        <i class="ph ph-corners-out" />
      </button>
      <span class="pill-div" />
      <button class="pill-btn" :data-tip="`Collage mode${keyHint('enterCollage')}`" @click="emit('collage')">
        <i class="ph ph-images" />
      </button>
    </div>
    <div
      v-if="menu"
      class="context-menu"
      :style="{ left: menu.x + 'px', top: menu.y + 'px' }"
      @pointerdown.stop
    >
      <button
        class="menu-item"
        :disabled="!saveEnabled"
        :title="saveEnabled ? '' : 'rotate first; jpg/png/webp only'"
        @click="doSave"
      >
        Save
      </button>
      <button class="menu-item" @click="doSaveAs">Save As…</button>
      <div class="menu-sep" />
      <button class="menu-item" @click="resetView">Reset view</button>
    </div>
    <div v-if="saveMsg" class="save-msg">{{ saveMsg }}</div>
  </div>
</template>

<style scoped>
.image-viewer {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #0a0b0c;
  cursor: grab;
  touch-action: none;
}
.image-viewer:active {
  cursor: grabbing;
}
.image-el {
  max-width: 100%;
  max-height: 100%;
  /* exif-rotated phone photos should display upright */
  image-orientation: from-image;
  user-select: none;
}
.image-error {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.5rem;
}
.image-error .hint {
  color: var(--color-neutral-500);
  max-width: 40ch;
  text-align: center;
}
.back-btn {
  position: absolute;
  top: 12px;
  left: 14px;
  z-index: 6;
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  border-radius: 8px;
  background: #17181ad9;
  border: 1px solid var(--color-neutral-900);
  backdrop-filter: blur(8px);
  color: var(--color-neutral-400);
  cursor: pointer;
  font-size: 16px;
}
.back-btn:hover {
  color: var(--color-accent-200);
  background: var(--color-accent-900);
}
.nav-arrow {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 6;
  width: 40px;
  height: 62px;
  display: grid;
  place-items: center;
  border-radius: 8px;
  background: #17181ad9;
  border: 1px solid var(--color-neutral-900);
  backdrop-filter: blur(8px);
  color: var(--color-neutral-400);
  cursor: pointer;
  font-size: 20px;
}
.nav-arrow:hover:not(:disabled) {
  color: var(--color-accent-200);
  background: var(--color-accent-900);
}
.nav-arrow:disabled {
  opacity: 0.2;
  cursor: default;
}
.nav-prev {
  left: 14px;
}
.nav-next {
  right: 14px;
}
.pill {
  position: absolute;
  left: 50%;
  bottom: 18px;
  transform: translateX(-50%);
  z-index: 6;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 5px;
  border-radius: 9px;
  background: #17181ad9;
  border: 1px solid var(--color-neutral-900);
  backdrop-filter: blur(8px);
  cursor: default;
}
.pill-btn {
  width: 32px;
  height: 32px;
  padding: 0;
  display: grid;
  place-items: center;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--color-neutral-400);
  cursor: pointer;
  font-size: 16px;
}
.pill-btn i {
  display: block;
  line-height: 1;
}
.pill-btn i::before {
  /* windows measures the glyph run narrower than it paints, which pushed
     the icon right of center; an explicit 1em box aligned to its left edge
     keeps layout and paint in step */
  display: block;
  width: 1em;
  text-align: left;
}
.pill-btn:hover {
  background: var(--color-accent-900);
  color: var(--color-accent-200);
}
.pill-pct {
  min-width: 46px;
  text-align: center;
  font-size: 12px;
  color: var(--color-neutral-400);
  font-variant-numeric: tabular-nums;
}
.pill-div {
  width: 1px;
  height: 18px;
  margin: 0 5px;
  background: var(--color-neutral-900);
}
.context-menu {
  position: fixed;
  z-index: 20;
  background: var(--color-surface);
  border: 1px solid var(--color-neutral-800);
  border-radius: 4px;
  padding: 2px;
  box-shadow: 0 4px 12px #0008;
}
.menu-item {
  display: block;
  width: 100%;
  background: none;
  border: none;
  color: var(--color-text);
  padding: 0.35rem 1rem;
  text-align: left;
  cursor: pointer;
  border-radius: 3px;
}
.menu-item:hover {
  background: var(--color-accent-900);
}
.menu-item:disabled {
  color: var(--color-neutral-600);
  cursor: default;
}
.menu-item:disabled:hover {
  background: none;
}
.menu-sep {
  height: 1px;
  margin: 2px 6px;
  background: var(--color-neutral-800);
}
.save-msg {
  position: absolute;
  left: 50%;
  bottom: 64px;
  transform: translateX(-50%);
  z-index: 7;
  padding: 5px 12px;
  border-radius: 6px;
  background: var(--color-surface);
  border: 1px solid var(--color-neutral-800);
  color: var(--color-accent-200);
  font-size: 12px;
}
</style>
