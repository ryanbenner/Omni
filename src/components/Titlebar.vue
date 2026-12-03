<script setup lang="ts">
import { getCurrentWindow } from "@tauri-apps/api/window";
import { keyHint } from "../composables/keymap";

defineProps<{
  sidebarOpen: boolean;
  settingsOpen?: boolean;
  subtitle?: string;
  locked?: boolean;
  canBack?: boolean;
  canForward?: boolean;
  canHome?: boolean;
}>();
defineEmits<{ toggleSidebar: []; toggleSettings: []; home: []; back: []; forward: [] }>();

const win = getCurrentWindow();
</script>

<template>
  <div class="titlebar" data-tauri-drag-region>
    <div class="tb-brand" data-tauri-drag-region>
      <span class="tb-logo-prism" data-tauri-drag-region />
      <span class="tb-name" data-tauri-drag-region>Omni</span>
      <span v-if="subtitle" class="tb-sub" data-tauri-drag-region>· {{ subtitle }}</span>
    </div>
    <button
      class="tb-icon tb-sidebar"
      :disabled="locked || settingsOpen"
      :inert="locked || settingsOpen || undefined"
      :title="sidebarOpen ? 'Hide file tree' : 'Show file tree'"
      @click="$emit('toggleSidebar')"
    >
      <i class="ph ph-sidebar-simple" />
    </button>
    <button
      class="tb-icon tb-gear"
      :class="{ active: settingsOpen }"
      :disabled="locked"
      :inert="locked || undefined"
      title="Settings"
      @click="$emit('toggleSettings')"
    >
      <i class="ph ph-gear" />
    </button>
    <div class="tb-sep" />
    <button
      class="tb-icon tb-nav tb-home"
      :disabled="locked || settingsOpen || !canHome"
      :inert="locked || settingsOpen || !canHome || undefined"
      title="Home"
      @click="$emit('home')"
    >
      <i class="ph ph-house" />
    </button>
    <button
      class="tb-icon tb-nav tb-back"
      :disabled="locked || settingsOpen || !canBack"
      :inert="locked || settingsOpen || !canBack || undefined"
      :title="'Back' + keyHint('back')"
      @click="$emit('back')"
    >
      <i class="ph ph-arrow-left" />
    </button>
    <button
      class="tb-icon tb-nav tb-forward"
      :disabled="locked || settingsOpen || !canForward"
      :inert="locked || settingsOpen || !canForward || undefined"
      :title="'Forward' + keyHint('forward')"
      @click="$emit('forward')"
    >
      <i class="ph ph-arrow-right" />
    </button>
    <div class="tb-spacer" data-tauri-drag-region />
    <div class="tb-controls">
      <button class="tb-btn tb-min" title="Minimize" @click="win.minimize()">
        <i class="ph ph-minus" />
      </button>
      <button class="tb-btn tb-max" title="Maximize" @click="win.toggleMaximize()">
        <i class="ph ph-square" />
      </button>
      <button
        class="tb-btn tb-close"
        title="Close"
        :disabled="locked"
        :inert="locked || undefined"
        @click="win.close()"
      >
        <i class="ph ph-x" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.titlebar {
  height: 28px;
  flex: none;
  display: flex;
  align-items: center;
  gap: 9px;
  padding-left: 6px;
  border-bottom: 1px solid var(--color-neutral-900);
  background: #131416;
  user-select: none;
}
.tb-icon {
  width: 22px;
  height: 22px;
  padding: 0;
  display: grid;
  place-items: center;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--color-neutral-400);
  cursor: pointer;
  font-size: 15px;
}
.tb-icon i {
  display: block;
  line-height: 1;
}
.tb-icon i::before {
  /* windows measures the glyph run narrower than it paints, which pushed
     the icon right of center; an explicit 1em box aligned to its left edge
     keeps layout and paint in step */
  display: block;
  width: 1em;
  text-align: left;
}
.tb-gear {
  /* the two tree/settings buttons sit closer than the brand does */
  margin-left: -5px;
}
.tb-sep {
  width: 1px;
  height: 14px;
  flex: none;
  background: var(--color-neutral-800);
}
.tb-icon:hover,
.tb-icon.active {
  background: var(--color-neutral-900);
  color: var(--color-accent-300);
}
.tb-nav:disabled {
  opacity: 0.35;
  cursor: default;
}
.tb-nav:disabled:hover {
  background: none;
  color: var(--color-neutral-400);
}
.tb-brand {
  display: flex;
  align-items: center;
  gap: 7px;
}
.tb-logo-prism {
  /* tiny gem matching the crystal app icon: rotated square, lit corner */
  width: 9px;
  height: 9px;
  border-radius: 2px;
  transform: rotate(45deg);
  background: linear-gradient(135deg, #f2d4fa 0%, var(--color-accent) 55%, var(--color-accent-700) 100%);
  filter: drop-shadow(0 0 3px color-mix(in srgb, var(--color-accent) 60%, transparent));
}
.tb-name {
  font-size: 12px;
  letter-spacing: 0.03em;
  color: var(--color-neutral-500);
}
.tb-spacer {
  flex: 1;
  align-self: stretch;
}
.tb-controls {
  display: flex;
  align-items: stretch;
  height: 28px;
}
.tb-btn {
  width: 40px;
  display: grid;
  place-items: center;
  border: none;
  background: none;
  color: var(--color-neutral-600);
  cursor: pointer;
  font-size: 13px;
}
.tb-max i {
  font-size: 11px;
}
.tb-btn:hover {
  background: var(--color-neutral-900);
  color: var(--color-text);
}
.tb-close:hover {
  background: #7a2b3a;
  color: var(--color-neutral-100);
}
.tb-sub {
  margin-left: 6px;
  color: var(--color-neutral-500);
  font-size: 12px;
  white-space: nowrap;
}
</style>
