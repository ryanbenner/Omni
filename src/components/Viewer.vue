<script setup lang="ts">
import { defineAsyncComponent, ref } from "vue";
import type { MediaItem, ViewerAction } from "../types";
import VideoPlayer from "./VideoPlayer.vue";
import ImageViewer from "./ImageViewer.vue";

// pdf.js is only fetched the first time a pdf opens
const PdfViewer = defineAsyncComponent(() => import("./PdfViewer.vue"));

defineProps<{ item: MediaItem; hasPrev?: boolean; hasNext?: boolean }>();
defineEmits<{ deleteFile: []; clipSaved: [path: string]; navigate: [dir: -1 | 1]; collage: []; back: [] }>();

const child = ref<{ handleAction: (a: ViewerAction) => boolean } | null>(null);

function handleAction(action: ViewerAction): boolean {
  return child.value?.handleAction(action) ?? false;
}

defineExpose({ handleAction });
</script>

<template>
  <VideoPlayer
    v-if="item.kind === 'video'"
    ref="child"
    :item="item"
    :has-prev="hasPrev"
    :has-next="hasNext"
    @delete-file="$emit('deleteFile')"
    @clip-saved="$emit('clipSaved', $event)"
    @navigate="$emit('navigate', $event)"
    @back="$emit('back')"
  />
  <PdfViewer
    v-else-if="item.kind === 'pdf'"
    ref="child"
    :item="item"
    :has-prev="hasPrev"
    :has-next="hasNext"
    @navigate="$emit('navigate', $event)"
    @back="$emit('back')"
  />
  <ImageViewer
    v-else
    ref="child"
    :item="item"
    :has-prev="hasPrev"
    :has-next="hasNext"
    @delete-file="$emit('deleteFile')"
    @navigate="$emit('navigate', $event)"
    @back="$emit('back')"
    @collage="$emit('collage')"
  />
</template>
