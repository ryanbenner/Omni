<script setup lang="ts">
import { open } from "@tauri-apps/plugin-dialog";

// compact is just the choose button, for showing beside a notice
defineProps<{ compact?: boolean }>();
const emit = defineEmits<{ chosen: [path: string]; drives: [] }>();

async function choose() {
  const picked = await open({ directory: true, multiple: false });
  if (typeof picked === "string") emit("chosen", picked);
}
</script>

<template>
  <button v-if="compact" class="fr-again" @click="choose">Choose folder…</button>
  <div v-else class="first-run">
    <i class="ph ph-house fr-icon"></i>
    <div class="fr-heading">Choose a home folder</div>
    <div class="fr-text">Omni will open this folder by default, and <i class="ph ph-house"></i> brings you back.</div>
    <button class="fr-choose" @click="choose"><i class="ph ph-folder-open"></i> Choose folder…</button>
    <span class="fr-link">or <button class="fr-drives" @click="emit('drives')">browse drives instead</button></span>
  </div>
</template>

<style scoped>
.first-run {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 2rem;
  gap: 10px;
}
.fr-icon {
  font-size: 44px;
  color: var(--color-accent-300);
  margin-bottom: 4px;
}
.fr-heading {
  font-size: 16px;
  font-weight: 500;
  color: var(--color-text);
}
.fr-text {
  max-width: 46ch;
  line-height: 1.45;
  font-size: 13.5px;
  color: var(--color-neutral-500);
}
.fr-choose {
  margin-top: 8px;
  padding: 0.5rem 1.1rem;
  border: none;
  border-radius: 8px;
  background: var(--color-accent);
  color: #fff;
  font-family: var(--font-body);
  font-size: 14px;
  display: inline-flex;
  gap: 8px;
  align-items: center;
  cursor: pointer;
}
.fr-choose:hover {
  background: var(--color-accent-600);
}
.fr-link {
  margin-top: 2px;
  font-size: 13px;
  color: var(--color-neutral-500);
}
.fr-drives,
.fr-again {
  padding: 0;
  border: none;
  background: none;
  color: var(--color-accent-300);
  font: inherit;
  cursor: pointer;
}
.fr-drives:hover,
.fr-again:hover {
  color: var(--color-accent-200);
}
.fr-choose:focus-visible,
.fr-drives:focus-visible,
.fr-again:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
</style>
