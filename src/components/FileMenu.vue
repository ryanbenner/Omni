<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import { settings } from "../composables/settings";
import { onEscape } from "../composables/dialogStack";
import { extOf } from "../composables/useImageSave";
import { invoke } from "@tauri-apps/api/core";
import { copyFile, copyPath, deleteEmptyFolder, deletePath } from "../composables/fileActions";

const props = defineProps<{
  x: number;
  y: number;
  path: string;
  name: string;
  kind: "file" | "folder";
  pinned: boolean;
}>();
const emit = defineEmits<{
  close: [];
  rename: [];
  deleted: [path: string];
  togglePin: [];
  collage: [];
}>();

// the wall decodes through the browser, which cannot read heic on windows
const COLLAGE_EXTS = ["jpg", "jpeg", "png", "gif", "webp", "bmp"];
function canCollage(name: string): boolean {
  return COLLAGE_EXTS.includes(extOf(name));
}

// delete asks in a pill where the menu was; a press anywhere else or escape
// closes it with nothing done
const confirming = ref(false);
// stays mounted until the delete settles: an unmounted component cannot emit
const deleting = ref(false);
// only empty folders can be deleted for now; greyed out until the check says so
const folderEmpty = ref(false);
if (props.kind === "folder") {
  invoke<boolean>("is_dir_empty", { path: props.path })
    .then((v) => (folderEmpty.value = v))
    .catch(() => {});
}

// window-level listener so clicking anywhere (stage included) dismisses
// ignored mid-delete: closing would unmount us before deleted is emitted
const dismiss = () => {
  if (!deleting.value) emit("close");
};
// opened near an edge, the menu (or the pill) is pulled back inside the window
const MARGIN = 4;
const box = ref<HTMLElement | null>(null);
const pos = ref({ left: props.x, top: props.y });
function place() {
  const el = box.value;
  const w = el?.offsetWidth ?? 0;
  const h = el?.offsetHeight ?? 0;
  pos.value = {
    left: Math.max(MARGIN, Math.min(props.x, window.innerWidth - w - MARGIN)),
    top: Math.max(MARGIN, Math.min(props.y, window.innerHeight - h - MARGIN)),
  };
}
watch([() => props.x, () => props.y, confirming], place, { flush: "post" });

let offEscape: (() => void) | null = null;
onMounted(() => {
  place();
  window.addEventListener("pointerdown", dismiss);
  offEscape = onEscape(dismiss);
});
onUnmounted(() => {
  window.removeEventListener("pointerdown", dismiss);
  offEscape?.();
});

function pick(action: () => void | Promise<void>) {
  return async () => {
    emit("close");
    await action();
  };
}

const onCopyFile = pick(() => copyFile(props.path));
const onCopyPath = pick(() => copyPath(props.path));

function onTogglePin() {
  emit("togglePin");
  emit("close");
}
function onCollage() {
  emit("collage");
  emit("close");
}
function onRename() {
  emit("rename");
  emit("close");
}

async function remove() {
  const path = props.path;
  deleting.value = true;
  const done = props.kind === "folder" ? await deleteEmptyFolder(path) : await deletePath(path);
  if (done) emit("deleted", path);
  emit("close");
}

function onDelete() {
  if (settings.general.confirmDelete) confirming.value = true;
  else remove();
}
</script>

<template>
  <div
    v-if="!confirming && !deleting"
    ref="box"
    class="context-menu"
    :style="{ left: pos.left + 'px', top: pos.top + 'px' }"
    @pointerdown.stop
  >
    <template v-if="kind === 'folder'">
      <button class="menu-item" @click="onTogglePin">
        <i class="ph ph-push-pin" />
        {{ pinned ? "Unpin folder" : "Pin folder" }}
      </button>
      <button class="menu-item" @click="onCopyPath">
        <i class="ph ph-path" />
        Copy path
      </button>
      <button
        class="menu-item"
        :disabled="!folderEmpty"
        :title="folderEmpty ? undefined : 'Only empty folders can be deleted'"
        @click="onDelete"
      >
        <i class="ph ph-trash" />
        Delete
      </button>
    </template>
    <template v-else>
      <button v-if="canCollage(name)" class="menu-item" @click="onCollage">
        <i class="ph ph-images" />
        Collage
      </button>
      <button class="menu-item" @click="onCopyFile">
        <i class="ph ph-copy" />
        Copy to clipboard
      </button>
      <button class="menu-item" @click="onCopyPath">
        <i class="ph ph-path" />
        Copy path
      </button>
      <button class="menu-item" @click="onRename">
        <i class="ph ph-pencil-simple" />
        Rename
      </button>
      <button class="menu-item" @click="onDelete">
        <i class="ph ph-trash" />
        Delete
      </button>
    </template>
  </div>
  <div
    v-else-if="!deleting"
    ref="box"
    class="confirm-pop tree-confirm"
    :style="{ left: pos.left + 'px', top: pos.top + 'px' }"
    @pointerdown.stop
  >
    <span class="confirm-text">Are you sure?</span>
    <button class="btn-yes" @click="remove">Yes</button>
    <button class="btn-no" @click="emit('close')">No</button>
  </div>
</template>

<style scoped>
.tree-confirm {
  position: fixed;
  /* the shared pill sits above its trash button by bottom; this one is placed by top */
  bottom: auto;
  z-index: 20;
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
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  background: none;
  border: none;
  color: var(--color-text);
  padding: 0.35rem 1rem 0.35rem 0.7rem;
  text-align: left;
  cursor: pointer;
  border-radius: 3px;
  font-size: 13px;
}
.menu-item i {
  font-size: 13px;
  color: var(--color-neutral-400);
}
.menu-item:not(:disabled):hover {
  background: var(--color-accent-900);
}
.menu-item:disabled {
  opacity: 0.4;
  cursor: default;
}
</style>
