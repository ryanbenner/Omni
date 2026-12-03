<script setup lang="ts">
import { onUnmounted, ref, watch } from "vue";
import { onEscape } from "../composables/dialogStack";
import type { SortMode } from "../composables/sortOrder";

const props = defineProps<{ modelValue: SortMode }>();
const emit = defineEmits<{ "update:modelValue": [mode: SortMode] }>();

const LABELS: Record<SortMode, string> = { az: "A-Z", recent: "Most Recent" };
const other = (m: SortMode): SortMode => (m === "az" ? "recent" : "az");

const root = ref<HTMLElement | null>(null);
const open = ref(false);
const close = () => (open.value = false);
// presses inside still reach the window, so other open menus close
const onPress = (e: PointerEvent) => {
  if (!(e.target instanceof Node && root.value?.contains(e.target))) close();
};

// listeners only while open: a press anywhere else or escape closes it
let offEscape: (() => void) | null = null;
function unlisten() {
  window.removeEventListener("pointerdown", onPress);
  offEscape?.();
  offEscape = null;
}
watch(open, (on) => {
  if (!on) return unlisten();
  window.addEventListener("pointerdown", onPress);
  offEscape = onEscape(close);
});
// watchers are already stopped by unmount, so this can't go through open
onUnmounted(unlisten);

function pick(mode: SortMode) {
  emit("update:modelValue", mode);
  close();
}
</script>

<template>
  <div ref="root" class="sort-control" :class="{ open }">
    <span class="sort-label">Sort By:</span>
    <div class="sort-value-wrap">
      <button class="sort-value" :aria-expanded="open" @click="open = !open">
        <span class="sort-text">{{ LABELS[props.modelValue] }}</span>
        <i class="ph caret-slot" :class="open ? 'ph-caret-up' : 'ph-caret-down'" />
      </button>
      <div v-if="open" class="sort-menu">
        <!-- an empty slot under the caret keeps the option on the value's centre -->
        <button class="sort-option" @click="pick(other(props.modelValue))">
          <span class="sort-text">{{ LABELS[other(props.modelValue)] }}</span>
          <span class="caret-slot" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* reads as one piece with the arrows beside it: same height, fill, border, corners */
.sort-control {
  --fill: #111214;
  position: relative;
  display: flex;
  align-items: stretch;
  height: 24px;
  box-sizing: border-box;
  border: 1px solid var(--color-neutral-900);
  border-radius: 6px;
  background: var(--fill);
  font-family: var(--font-body);
  font-size: 12px;
  color: var(--color-neutral-400);
}
.sort-control.open {
  border-bottom-right-radius: 0;
}
.sort-label {
  display: flex;
  align-items: center;
  padding: 0 8px;
  color: var(--color-neutral-500);
  white-space: nowrap;
}
/* fixed width that fits the longer label, so the box never changes size */
.sort-value-wrap {
  position: relative;
  width: 110px;
  border-left: 1px solid var(--color-neutral-900);
}
.sort-value,
.sort-option {
  display: flex;
  align-items: center;
  width: 100%;
  height: 100%;
  padding: 0 6px 0 8px;
  border: none;
  background: none;
  color: inherit;
  font: inherit;
  white-space: nowrap;
  cursor: pointer;
}
/* the label is centred in the room left of the caret, never under it */
.sort-text {
  flex: 1;
  text-align: center;
}
.caret-slot {
  flex: none;
  width: 12px;
  font-size: 10px;
  text-align: right;
}
.sort-value {
  border-radius: 0 5px 5px 0;
}
.sort-control.open .sort-value {
  border-bottom-right-radius: 0;
}
.sort-value:hover,
.sort-option:hover {
  color: var(--color-accent-300);
}
/* the compartment hangs straight down from the value section, over whatever
   is below, so opening it never moves the page */
.sort-menu {
  position: absolute;
  top: calc(100% + 1px);
  left: -1px;
  right: -1px;
  z-index: 15;
  height: 24px;
  box-sizing: border-box;
  border: 1px solid var(--color-neutral-900);
  border-top: none;
  border-radius: 0 0 6px 6px;
  background: var(--fill);
}
.sort-option {
  border-radius: 0 0 5px 5px;
}
</style>
