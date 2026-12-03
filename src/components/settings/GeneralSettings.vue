<script setup lang="ts">
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { type LaunchMode } from "../../composables/settings";
import { draft } from "../../composables/settingsDraft";
import SettingRow from "./SettingRow.vue";
import SettingToggle from "./SettingToggle.vue";
import SettingSelect from "./SettingSelect.vue";

const launchOptions: { value: LaunchMode; label: string }[] = [
  { value: "home", label: "Home folder" },
  { value: "folder", label: "Last folder" },
  { value: "file", label: "Last file" },
  { value: "drives", label: "This PC" },
];

const onWindows = navigator.userAgent.includes("Windows");

async function changeHome() {
  const picked = await open({ directory: true, multiple: false });
  if (typeof picked === "string") draft.general.homeFolder = picked;
}

function openDefaultApps() {
  openUrl("ms-settings:defaultapps").catch(() => {});
}
</script>

<template>
  <SettingRow label="Show file tree at launch" description="Applies the next time Omni starts.">
    <SettingToggle v-model="draft.general.sidebarAtLaunch" />
  </SettingRow>
  <SettingRow label="Offer to resume the last collage" description="Shows a Resume button above the folder grid.">
    <SettingToggle v-model="draft.general.offerResume" />
  </SettingRow>
  <SettingRow label="Wrap around at the end of a folder" description="Next on the last file goes back to the first.">
    <SettingToggle v-model="draft.general.wrapAround" />
  </SettingRow>
  <SettingRow label="Show hidden files" description="Includes dotfiles and Windows hidden files.">
    <SettingToggle v-model="draft.general.showHidden" />
  </SettingRow>
  <SettingRow
    label="At launch, show"
    description="Applies the next time Omni starts. Opening a file directly takes priority."
  >
    <SettingSelect v-model="draft.general.launch" :options="launchOptions" />
  </SettingRow>
  <SettingRow label="Home folder">
    <span class="home-path" :title="draft.general.homeFolder ?? undefined">
      {{ draft.general.homeFolder ?? "Not set" }}
    </span>
    <button class="btn-outline" @click="changeHome">Change…</button>
  </SettingRow>
  <SettingRow
    label="Open the first file when opening a pin"
    description="Videos and pictures only. The tree still scrolls to the folder."
  >
    <SettingToggle v-model="draft.general.openPinFirst" />
  </SettingRow>
  <SettingRow label="Purple folder tiles" description="Colors each folder's tab and outline in Omni purple.">
    <SettingToggle v-model="draft.general.purpleFolders" />
  </SettingRow>
  <SettingRow label="Confirm before moving to the Recycle Bin">
    <SettingToggle v-model="draft.general.confirmDelete" />
  </SettingRow>
  <SettingRow v-if="onWindows" label="Default app" description="Opens Windows Settings to make Omni the default.">
    <button class="btn-outline" @click="openDefaultApps">Set Default</button>
  </SettingRow>
</template>

<style scoped>
.home-path {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--color-neutral-400);
}
.btn-outline {
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--color-accent);
  border-radius: 7px;
  background: transparent;
  color: var(--color-accent);
  font-family: var(--font-body);
  font-size: 12px;
  cursor: pointer;
}
.btn-outline:hover {
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
}
.btn-outline:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
</style>
