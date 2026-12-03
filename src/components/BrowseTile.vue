<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { tileLabel } from "../composables/pathUtils";
import type { ThumbResult } from "../composables/thumbnails";
import { settings } from "../composables/settings";
import type { MediaKind } from "../types";

const props = defineProps<{
  kind: "drive" | "folder" | "file";
  name: string;
  // the folder the grid shows, whose name file labels drop
  folderName: string;
  mediaKind?: MediaKind;
  // undefined while loading or not yet requested, null when none could be made
  thumb: ThumbResult | null | undefined;
  count: number | null;
  highlight: boolean;
  focusable: boolean;
  renaming: boolean;
}>();
const emit = defineEmits<{
  commitRename: [newName: string];
  cancelRename: [];
}>();

const label = computed(() => tileLabel(props.name, props.folderName));

const typeIcon = computed(() =>
  props.mediaKind === "video"
    ? "ph-film-slate"
    : props.mediaKind === "collage"
      ? "ph-images"
      : props.mediaKind === "pdf"
        ? "ph-file-pdf"
        : "ph-image",
);

function formatDuration(seconds: number): string {
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

// ffmpeg reports a tiny duration for stills too, so only videos get a badge
const duration = computed(() =>
  props.mediaKind === "video" && props.thumb && props.thumb.duration !== null
    ? formatDuration(props.thumb.duration)
    : null,
);

// the cached jpg can vanish (startup eviction) after lookup returned it:
// a picture that fails to load shows the icon instead
const broken = ref(false);
watch(() => props.thumb?.src, () => (broken.value = false));
const pic = computed(() => (broken.value ? null : props.thumb));

const input = ref<HTMLInputElement | null>(null);
const draft = ref("");
watch(
  () => props.renaming,
  (on) => {
    if (!on) return;
    draft.value = props.name;
    nextTick(() => {
      const el = input.value;
      if (!el) return;
      el.focus();
      // preselect the stem so typing replaces the name but keeps the extension
      const dot = props.name.lastIndexOf(".");
      el.setSelectionRange(0, dot > 0 ? dot : el.value.length);
    });
  },
  { immediate: true },
);
</script>

<template>
  <div
    class="tile"
    :class="[kind === 'file' ? 'file-tile' : 'folder-tile', { highlight }]"
    role="button"
    :tabindex="focusable ? 0 : -1"
  >
    <template v-if="kind === 'file'">
      <div class="thumb">
        <img v-if="pic" :src="pic.src" alt="" decoding="async" draggable="false" @error="broken = true" />
        <i v-else class="ph type-icon" :class="typeIcon" />
        <span v-if="duration" class="duration">{{ duration }}</span>
      </div>
      <input
        v-if="renaming"
        ref="input"
        v-model="draft"
        class="rename-input"
        spellcheck="false"
        @keydown.enter.prevent="emit('commitRename', draft)"
        @keydown.esc.prevent="emit('cancelRename')"
        @blur="emit('cancelRename')"
        @click.stop
      />
      <div v-else class="tile-label" :title="name">{{ label.stem }}<span class="ext">{{ label.ext }}</span></div>
    </template>
    <template v-else>
      <div class="cover" :class="{ purple: kind === 'folder' && settings.general.purpleFolders }">
        <div v-if="kind === 'folder'" class="tab" />
        <div class="pic" :class="{ shaded: pic && count, tabbed: kind === 'folder' }">
          <img v-if="pic" :src="pic.src" alt="" decoding="async" draggable="false" @error="broken = true" />
          <i v-else class="ph type-icon" :class="kind === 'drive' ? 'ph-hard-drives' : 'ph-folder'" />
        </div>
        <span v-if="count" class="count">{{ count }}</span>
      </div>
      <div class="tile-label folder-label" :title="name">{{ name }}</div>
    </template>
  </div>
</template>

<style scoped>
.tile {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
  cursor: pointer;
  outline: none;
}
.thumb,
.pic {
  position: relative;
  aspect-ratio: 16 / 9;
  border-radius: 7px;
  overflow: hidden;
  background: var(--color-neutral-900);
  outline: 1px solid #ffffff12;
  display: grid;
  place-items: center;
}.thumb img,
.pic img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.type-icon {
  font-size: 30px;
  color: var(--color-neutral-700);
}
.duration,
.count {
  position: absolute;
  right: 5px;
  bottom: 5px;
  padding: 1px 6px;
  border-radius: 9px;
  background: #000b;
  color: #ddd;
  font-size: 11px;
  line-height: 1.4;
}
.tile-label {
  font-size: 12.5px;
  line-height: 1.3;
  color: var(--color-neutral-300);
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.ext {
  color: var(--color-neutral-600);
}
.tile:hover .tile-label {
  color: var(--color-text);
}

/* folder style c: one cover frame under a small folder tab */
.cover {
  position: relative;
  padding-top: 8px;
}
.tab {
  position: absolute;
  left: 0;
  top: 0;
  width: 44px;
  height: 10px;
  border-radius: 5px 5px 0 0;
  background: var(--color-neutral-800);
}
.pic.tabbed {
  border-radius: 0 7px 7px 7px;
  outline-color: var(--color-neutral-800);
}
.cover.purple .tab {
  background: var(--color-accent);
}
.cover.purple .pic.tabbed {
  outline-color: var(--color-accent);
}
/* keeps the count chip readable over bright covers */
.pic.shaded::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow: inset 0 -26px 22px -14px #000a;
}
.count {
  font-size: 10.5px;
  z-index: 1;
}
.folder-label {
  text-align: center;
  color: var(--color-text);
}

.tile:focus-visible .thumb,
.tile:focus-visible .pic {
  outline: 2px solid var(--color-neutral-400);
  outline-offset: 2px;
}
.tile.highlight .thumb,
.tile.highlight .pic {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
.tile.highlight .tile-label {
  color: var(--color-text);
}

.rename-input {
  min-width: 0;
  height: 22px;
  padding: 0 4px;
  font: inherit;
  font-size: 12.5px;
  color: var(--color-text);
  background: #101113;
  border: 1px solid var(--color-accent-700);
  border-radius: 3px;
  outline: none;
}
</style>
