<script setup lang="ts">
// the arrow button in the stage's top-left corner, one look for the player
// and the folder view; disabled when history has nowhere to go that way
defineProps<{ icon: string; disabled?: boolean }>();
</script>

<template>
  <button class="stage-nav-btn" :disabled="disabled" :inert="disabled || undefined">
    <i class="ph" :class="icon" />
  </button>
</template>

<style scoped>
.stage-nav-btn {
  display: grid;
  place-items: center;
  width: 28px;
  height: 24px;
  border-radius: 6px;
  background: #141517b3;
  border: 1px solid var(--color-neutral-900);
  color: var(--color-neutral-400);
  cursor: pointer;
  font-size: 15px;
  pointer-events: auto;
  transition: opacity 0.2s;
}
.stage-nav-btn:not(:disabled):hover {
  color: var(--color-accent-300);
  border-color: var(--color-accent-700);
}
.stage-nav-btn:disabled {
  opacity: 0.35;
  cursor: default;
}
/* the player's auto-hiding controls */
.stage-nav-btn.hidden {
  opacity: 0;
  pointer-events: none;
}
</style>
