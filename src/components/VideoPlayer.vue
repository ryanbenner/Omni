<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { DirListing, MediaItem, ViewerAction } from "../types";
import { clampTime, formatTime, SPEEDS } from "../composables/videoControls";
import TrimBar from "./TrimBar.vue";
import ExportPanel from "./ExportPanel.vue";
import { useTrim } from "../composables/useTrim";
import {
  clipCapBytes,
  ensureMp4,
  estimateClipBytes,
  formatMB,
  newClipName,
  useExport,
  type ExportRequest,
} from "../composables/useExport";
import { parentDir, sepOf } from "../composables/pathUtils";
import { settings } from "../composables/settings";
import { keyHint } from "../composables/keymap";
import { onEscape } from "../composables/dialogStack";
import { usePersistentVolume } from "../composables/usePersistentVolume";

const props = defineProps<{ item: MediaItem; hasPrev?: boolean; hasNext?: boolean }>();
const emit = defineEmits<{ deleteFile: []; clipSaved: [path: string]; navigate: [dir: -1 | 1]; back: [] }>();

function navClick(dir: -1 | 1, e: MouseEvent) {
  emit("navigate", dir);
  // drop focus so space keeps controlling the video, not this button
  (e.currentTarget as HTMLElement).blur();
}

const trim = useTrim();
const exporter = useExport();
const exportName = ref("");
const capped = ref(false);
const toast = ref<string | null>(null);
let toastTimer = 0;

// naming happens up front for both flows; the trim ui hides behind the modal
const naming = ref<{ replace: boolean; draft: string; error: string } | null>(null);
const nameInput = ref<HTMLInputElement | null>(null);
let dirNames: string[] = [];

async function onRequestExport(replace: boolean) {
  const dir = parentDir(props.item.path);
  try {
    // hidden files still collide with a clip name, so list every file
    const listing = await invoke<DirListing>("read_dir_entries", { path: dir, showHidden: true });
    dirNames = listing.files.map((f) => f.name);
  } catch {
    dirNames = [];
  }
  const draft = replace ? props.item.name : newClipName(props.item.name, dirNames);
  naming.value = { replace, draft, error: "" };
  nextTick(() => {
    const el = nameInput.value;
    el?.focus();
    const dot = draft.lastIndexOf(".");
    el?.setSelectionRange(0, dot > 0 ? dot : draft.length);
  });
}

function cancelNaming() {
  // back out one step: trim state is untouched, keep editing
  naming.value = null;
}

function confirmNaming() {
  const n = naming.value;
  if (!n) return;
  const raw = n.draft.trim();
  if (!raw || raw.includes("/") || raw.includes("\\")) {
    n.error = "enter a name without slashes";
    return;
  }
  const name = ensureMp4(raw);
  const self = props.item.name.toLowerCase();
  const collides = dirNames.some(
    (x) =>
      x.toLowerCase() === name.toLowerCase() &&
      (!n.replace || x.toLowerCase() !== self),
  );
  if (collides) {
    n.error = `${name} already exists`;
    return;
  }
  naming.value = null;
  onExport(capped.value ? "discord" : "precise", n.replace, name);
}

const sizeLabel = computed(() => {
  if (!trim.active.value) return "";
  const est = estimateClipBytes(props.item.size, trim.duration.value, trim.keptDuration.value);
  if (est <= 0) return "";
  const cap = clipCapBytes();
  if (capped.value && est > cap) {
    return `~${formatMB(cap)} (capped from ${formatMB(est)})`;
  }
  if (capped.value) return `${formatMB(est)} · under the cap`;
  return `${formatMB(est)}`;
});

function flash(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toast.value = null), 4000);
}

function toggleTrim() {
  if (trim.active.value) {
    trim.exit();
    return;
  }
  const el = video.value;
  if (!el || !Number.isFinite(el.duration)) return;
  el.pause();
  capped.value = settings.video.capByDefault;
  trim.enter(el.duration, floor.value);
}

function onScrub(t: number) {
  const el = video.value;
  if (el) el.currentTime = Math.max(floor.value, t);
}

async function onExport(
  mode: "precise" | "discord",
  replace: boolean,
  chosenName: string,
) {
  const srcPath = props.item.path;
  const srcName = props.item.name;
  const el = video.value;
  if (!el || exporter.running.value) return;
  el.pause();
  const dir = parentDir(srcPath);
  const sep = sepOf(srcPath);
  const stem = srcName.replace(/\.[^.]+$/, "");
  const target = mode === "discord" ? clipCapBytes() : undefined;
  try {
    if (!replace) {
      const output = dir + sep + chosenName;
      exportName.value = chosenName;
      await runExport({ input: srcPath, output, mode, target });
      flash(`Saved ${chosenName}`);
      trim.exit();
      emit("clipSaved", output);
    } else {
      const tmp = dir + sep + stem + ".omniexport.tmp.mp4";
      const finalName = chosenName;
      exportName.value = srcName;
      await runExport({ input: srcPath, output: tmp, mode, target });
      // collision check happens before the original is touched, so a bad
      // chosen name can still be aborted with both copies intact
      const listing = await invoke<DirListing>("read_dir_entries", { path: dir, showHidden: true });
      const collides = listing.files.some(
        (f) =>
          f.name.toLowerCase() === finalName.toLowerCase() &&
          f.name.toLowerCase() !== srcName.toLowerCase(),
      );
      if (collides) {
        await invoke("delete_file", { path: tmp }).catch(() => {});
        flash("Export failed: " + finalName + " already exists");
        return;
      }
      try {
        await invoke("delete_file", { path: srcPath });
      } catch {
        // original untouched: keep it, keep the clip, say so plainly
        flash(`Couldn't replace — original untouched; trimmed clip kept as ${stem}.omniexport.tmp.mp4`);
        return;
      }
      try {
        const newPath = await invoke<string>("rename_file", { path: tmp, newName: finalName });
        flash("Replaced");
        trim.exit();
        emit("clipSaved", newPath);
      } catch {
        try {
          const fallbackPath = await invoke<string>("rename_file", {
            path: tmp,
            newName: srcName,
          });
          flash("Replaced (kept original name — chosen name was taken)");
          trim.exit();
          emit("clipSaved", fallbackPath);
        } catch {
          flash(
            "Export kept as " + stem + ".omniexport.tmp.mp4 — original is in the Recycle Bin",
          );
        }
      }
    }
  } catch (e) {
    const msg = String(e);
    if (!msg.includes("cancelled")) flash("Export failed: " + msg);
  }
}

function runExport(o: { input: string; output: string; mode: ExportRequest["mode"]; target?: number }) {
  const req: ExportRequest = {
    input: o.input,
    output: o.output,
    inSec: trim.inSec.value,
    outSec: trim.outSec.value,
    mode: o.mode,
    targetBytes: o.target,
  };
  return exporter.run(req);
}

const container = ref<HTMLElement | null>(null);
const video = ref<HTMLVideoElement | null>(null);
const wrap = ref<HTMLElement | null>(null);

// the file name sits in the letterbox band above the picture, so it needs the
// band's height: the wrap size against the video's natural aspect
const natural = ref({ w: 0, h: 0 });
const wrapSize = ref({ w: 0, h: 0 });
const NAME_BAND_MIN = 24;
let wrapObserver: ResizeObserver | null = null;
function measureWrap() {
  const r = wrap.value?.getBoundingClientRect();
  if (r) wrapSize.value = { w: r.width, h: r.height };
}
const topGap = computed(() => {
  const { w, h } = wrapSize.value;
  const n = natural.value;
  if (!w || !h || !n.w || !n.h) return 0;
  const rendered = Math.min(h, (w * n.h) / n.w);
  return (h - rendered) / 2;
});
const showName = computed(() => topGap.value >= NAME_BAND_MIN);
// a replace rewrites the file at the same path; the version query makes it a
// new url so the element and webview's media cache drop the old bytes. the
// asset protocol only reads the path, so the query never reaches the disk
const baseSrc = computed(
  () => `${convertFileSrc(props.item.path)}?v=${props.item.mtime}-${props.item.size}`,
);
// some saves open with junk where the video should be; the webview stops on it,
// so such a clip loads from its first clean keyframe and never seeks before it
const cleanStart = ref<number | null>(null);
const floor = computed(() => cleanStart.value ?? 0);
const src = computed(() =>
  cleanStart.value === null ? baseSrc.value : `${baseSrc.value}#t=${cleanStart.value}`,
);
const note = computed(() =>
  cleanStart.value === null ? "" : `First ${formatTime(cleanStart.value)} didn't save`,
);

const playing = ref(false);
const currentTime = ref(0);
const duration = ref(0);
const volume = ref(1);
const muted = ref(false);
usePersistentVolume(volume, muted);
// the store can move these while the settings slider is dragged
watch([volume, muted], ([v, m]) => {
  const el = video.value;
  if (!el) return;
  el.volume = v;
  el.muted = m;
});
const failed = ref(false);
// why it failed, from ffmpeg's read of the file; empty until that answers
const failureHint = ref("");
const speed = ref(settings.video.defaultSpeed);

const FRAME = 1 / 60;
const SHUTTLE_RATE = 0.1;

// holding a step key past STEP_HOLD_MS goes slow motion: forward plays at 10% speed,
// backward steps at 10% speed (video elements cannot play in reverse, so rev is a seek loop)
const shuttle = ref<"fwd" | "rev" | null>(null);
let priorRate = settings.video.defaultSpeed;
let revRaf = 0;
let revLastTs = 0;

function stopRevLoop() {
  if (revRaf) cancelAnimationFrame(revRaf);
  revRaf = 0;
}

function revTick(ts: number) {
  const el = video.value;
  if (!el || shuttle.value !== "rev") return;
  const dt = revLastTs ? (ts - revLastTs) / 1000 : 0;
  revLastTs = ts;
  const stop = trim.active.value ? trim.inSec.value : floor.value;
  el.currentTime = Math.max(stop, el.currentTime - SHUTTLE_RATE * dt);
  revRaf = requestAnimationFrame(revTick);
}

function startShuttle(direction: 1 | -1) {
  const el = video.value;
  if (!el) return;
  const mode = direction > 0 ? "fwd" : "rev";
  if (shuttle.value === mode) return;
  if (shuttle.value === null) {
    priorRate = el.playbackRate;
  }
  stopRevLoop();
  shuttle.value = mode;
  if (mode === "fwd") {
    el.playbackRate = SHUTTLE_RATE;
    play(el);
  } else {
    el.pause();
    el.playbackRate = priorRate;
    revLastTs = 0;
    revRaf = requestAnimationFrame(revTick);
  }
}

function stopShuttle(direction: 1 | -1) {
  const el = video.value;
  const mode = direction > 0 ? "fwd" : "rev";
  if (!el || shuttle.value !== mode) return;
  stopRevLoop();
  shuttle.value = null;
  el.playbackRate = priorRate;
  el.pause();
}

const STEP_HOLD_MS = 250;
// held step keys in press order: the most recent one owns the video
let stepOrder: (1 | -1)[] = [];
const stepTimers: Record<string, number> = {};
const stepPassed: Record<string, boolean> = {};

function stepStart(direction: 1 | -1) {
  const el = video.value;
  if (!el || stepOrder.includes(direction)) return;
  const prev = stepOrder[stepOrder.length - 1];
  if (prev) stopShuttle(prev);
  stepOrder.push(direction);
  stepPassed[direction] = false;
  el.pause();
  seekBy(direction * FRAME);
  clampToTrim(el);
  stepTimers[direction] = window.setTimeout(() => {
    stepPassed[direction] = true;
    if (stepOrder[stepOrder.length - 1] === direction) startShuttle(direction);
  }, STEP_HOLD_MS);
}

function stepStop(direction: 1 | -1) {
  if (!stepOrder.includes(direction)) return;
  const wasOwner = stepOrder[stepOrder.length - 1] === direction;
  stepOrder = stepOrder.filter((d) => d !== direction);
  clearTimeout(stepTimers[direction]);
  if (!wasOwner) return;
  stopShuttle(direction);
  video.value?.pause();
  // hand the video back to the key still held, past its threshold or not
  const next = stepOrder[stepOrder.length - 1];
  if (next && stepPassed[next]) startShuttle(next);
}

function clearSteps() {
  stepOrder.forEach((d) => clearTimeout(stepTimers[d]));
  stepOrder = [];
}

function clampToTrim(el: HTMLVideoElement) {
  if (trim.active.value) {
    el.currentTime = Math.min(trim.outSec.value, Math.max(trim.inSec.value, el.currentTime));
  }
}

function clearShuttle() {
  clearSteps();
  stopRevLoop();
  shuttle.value = null;
}

function setSpeed(v: number) {
  speed.value = v;
  const el = video.value;
  // shuttle owns playbackRate while active; restore lands on the new choice
  if (el && shuttle.value === null) el.playbackRate = v;
  priorRate = v;
}

// hold-to-fast-forward: pressing on a playing video for longer than a click
// runs it at the hold rate until release; a short press still toggles play/pause
const HOLD_MS = 250;
const holding = ref(false);
let holdTimer = 0;
let holdFired = false;

function onVideoDown(e: PointerEvent) {
  if (e.button !== 0) return;
  clearTimeout(holdTimer);
  holdFired = false;
  if (!settings.video.holdRate) return;
  holdTimer = window.setTimeout(() => {
    const el = video.value;
    if (!el || el.paused || shuttle.value !== null) return;
    holding.value = true;
    holdFired = true;
    el.playbackRate = settings.video.holdRate;
  }, HOLD_MS);
}

function endHold() {
  clearTimeout(holdTimer);
  if (!holding.value) return;
  holding.value = false;
  const el = video.value;
  // shuttle may have started mid-hold and captured the hold rate as its restore rate
  if (el && shuttle.value === null) el.playbackRate = speed.value;
  priorRate = speed.value;
}

function onVideoClick() {
  // the click that ends a hold must not pause the video
  if (holdFired) {
    holdFired = false;
    return;
  }
  togglePlay();
}

const chipLabel = computed(() => {
  if (holding.value) return settings.video.holdRate + "x";
  if (shuttle.value === "fwd") return "0.1x";
  if (shuttle.value === "rev") return "-0.1x";
  return speed.value + "x";
});

// custom dropdown: the native select popup cannot be styled to match the pill
const speedMenuOpen = ref(false);

function closeSpeedMenu() {
  speedMenuOpen.value = false;
}

// delete asks in a small popover by the trash icon; a press anywhere else or
// escape closes it with nothing done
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

function toggleSpeedMenu() {
  speedMenuOpen.value = !speedMenuOpen.value;
}

function pickSpeed(s: number) {
  setSpeed(s);
  speedMenuOpen.value = false;
}

watch(speedMenuOpen, (open) => {
  if (open) window.addEventListener("pointerdown", closeSpeedMenu);
  else window.removeEventListener("pointerdown", closeSpeedMenu);
});


// a brief badge with the icon of the action just taken; it fades over 0.2 s
const badge = ref<"play" | "pause" | null>(null);
let flashTimer = 0;
function flashBadge(kind: "play" | "pause") {
  badge.value = kind;
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => (badge.value = null), 200);
}

// on-screen skips clamp at the clip edges and never change files
function skip(dir: -1 | 1) {
  seekBy(dir * settings.video.skipStep);
}

// controls live over the video and only show while the mouse is around
const controlsVisible = ref(false);
let hideTimer = 0;

function showControls() {
  controlsVisible.value = true;
  clearTimeout(hideTimer);
  const ms = settings.video.hideControlsMs;
  if (ms) hideTimer = window.setTimeout(() => (controlsVisible.value = false), ms);
}

function hideControls() {
  clearTimeout(hideTimer);
  controlsVisible.value = false;
}

onMounted(() => {
  measureWrap();
  // jsdom has no ResizeObserver; the mount measurement covers tests
  if (typeof ResizeObserver !== "undefined" && wrap.value) {
    wrapObserver = new ResizeObserver(measureWrap);
    wrapObserver.observe(wrap.value);
  }
});

onUnmounted(() => {
  wrapObserver?.disconnect();
  clearSteps();
  stopRevLoop();
  clearTimeout(holdTimer);
  clearTimeout(hideTimer);
  clearTimeout(toastTimer);
  clearTimeout(flashTimer);
  window.removeEventListener("pointerdown", closeSpeedMenu);
  closeConfirm();
});

watch(baseSrc, () => {
  // new file: reset transient state, keep volume and mute
  failed.value = false;
  failureHint.value = "";
  cleanStart.value = null;
  cleanChecked = false;
  currentTime.value = 0;
  duration.value = 0;
  speed.value = settings.video.defaultSpeed;
  speedMenuOpen.value = false;
  clearShuttle();
  endHold();
  naming.value = null;
  if (exporter.running.value) exporter.cancel();
  trim.exit();
});

function onLoadedMetadata() {
  const el = video.value;
  if (!el) return;
  natural.value = { w: el.videoWidth, h: el.videoHeight };
  measureWrap();
  duration.value = el.duration;
  el.playbackRate = speed.value;
  el.volume = volume.value;
  el.muted = muted.value;
  if (!settings.video.startPaused) el.play().catch(() => {});
}

function onTimeUpdate() {
  const el = video.value;
  currentTime.value = el?.currentTime ?? 0;
  if (el && trim.active.value && !el.paused && el.currentTime >= trim.outSec.value) {
    el.pause();
    el.currentTime = trim.outSec.value;
  }
}

type PlayFailure =
  | { kind: "unreadable" | "mkv" | "hevc" | "damaged" }
  | { kind: "unsupported"; codec: string };

function hintFor(f: PlayFailure): string {
  switch (f.kind) {
    case "damaged":
      return "This clip didn't save correctly. Its video data is damaged, so other players will likely fail on it too.";
    case "hevc":
      return 'This video is HEVC/H.265 (common for ShadowPlay HDR or high-quality captures). Install the free "HEVC Video Extensions" from the Microsoft Store, then reopen the file.';
    case "mkv":
      return ".mkv files can't play in this viewer yet.";
    case "unsupported":
      return `This video is ${f.codec}, which this viewer can't play.`;
    case "unreadable":
      return "Omni couldn't read the file. It may have been moved, renamed, or locked by another program.";
  }
}

// once per file: a second error after the clean start is a different problem
let cleanChecked = false;

async function onError() {
  const from = baseSrc.value;
  const path = props.item.path;
  if (!cleanChecked) {
    cleanChecked = true;
    const start = await invoke<number | null>("clean_start", { path }).catch(() => null);
    // another file may have opened while the scan ran
    if (baseSrc.value !== from) return;
    if (typeof start === "number" && start > 0) {
      cleanStart.value = start;
      return;
    }
  }
  failed.value = true;
  const hint = await invoke<PlayFailure>("probe_video", { path }).then(
    hintFor,
    () => "Windows couldn't decode this video.",
  );
  // another file may have opened while ffmpeg ran
  if (baseSrc.value === from && failed.value) failureHint.value = hint;
}

// play() on an ended video restarts at 0, which a clip with a damaged start can't decode
function play(el: HTMLVideoElement) {
  if (el.ended && floor.value) el.currentTime = floor.value;
  el.play().catch(() => {});
}

// the loop attribute also rewinds to 0, so such a clip loops by hand
function onEnded() {
  const el = video.value;
  if (el && settings.video.loop && floor.value) {
    el.currentTime = floor.value;
    el.play().catch(() => {});
  }
}

function togglePlay() {
  const el = video.value;
  if (!el) return;
  if (el.paused) {
    if (
      trim.active.value &&
      (el.currentTime < trim.inSec.value || el.currentTime >= trim.outSec.value - 0.01)
    ) {
      el.currentTime = trim.inSec.value;
    }
    play(el);
    flashBadge("play");
  } else {
    el.pause();
    flashBadge("pause");
  }
}

function seekBy(seconds: number) {
  const el = video.value;
  if (!el) return;
  el.currentTime = Math.max(floor.value, clampTime(el.currentTime + seconds, el.duration));
}

function seekToFraction(e: MouseEvent) {
  const el = video.value;
  const bar = e.currentTarget as HTMLElement;
  if (!el || !Number.isFinite(el.duration)) return;
  const rect = bar.getBoundingClientRect();
  const frac = (e.clientX - rect.left) / rect.width;
  el.currentTime = Math.max(floor.value, clampTime(frac * el.duration, el.duration));
}

function setVolume(e: Event) {
  volume.value = Number((e.target as HTMLInputElement).value);
  if (video.value) video.value.volume = volume.value;
  // moving the bar while muted means the user wants to hear it
  if (muted.value) toggleMute();
}

function toggleMute() {
  muted.value = !muted.value;
  if (video.value) video.value.muted = muted.value;
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else container.value?.requestFullscreen();
}

function handleAction(action: ViewerAction): boolean {
  // release must clear held state even when the video is unavailable
  if (action.type === "stepStop") {
    stepStop(action.direction);
    return true;
  }
  const el = video.value;
  if (!el || failed.value) return false;
  switch (action.type) {
    case "playPause":
      togglePlay();
      return true;
    case "seek": {
      seekBy(action.seconds);
      clampToTrim(el);
      return true;
    }
    case "stepStart":
      stepStart(action.direction);
      return true;
    case "toggleMute":
      toggleMute();
      return true;
    case "toggleFullscreen":
      toggleFullscreen();
      return true;
    case "setIn":
      if (trim.active.value) trim.setIn(el.currentTime);
      return true;
    case "setOut":
      if (trim.active.value) trim.setOut(el.currentTime);
      return true;
    case "exitTrim":
      if (!trim.active.value) return false;
      trim.exit();
      return true;
    default:
      return false;
  }
}

defineExpose({ handleAction });

const progress = computed(() =>
  duration.value > 0 ? (currentTime.value / duration.value) * 100 : 0,
);
</script>

<template>
  <div
    ref="container"
    class="video-player"
    @pointermove="showControls"
    @pointerleave="hideControls"
  >
    <div v-if="failed" class="video-error">
      <!-- always shown: there are no controls here to wake it -->
      <div class="top-left">
        <button
          class="back-btn"
          title="Back to folder"
          @click="emit('back'); ($event.currentTarget as HTMLElement).blur()"
        >
          <i class="ph ph-arrow-left" />
        </button>
      </div>
      <p>Couldn't play {{ item.name }}.</p>
      <p v-if="failureHint" class="hint">{{ failureHint }}</p>
    </div>
    <div v-else ref="wrap" class="video-wrap">
      <div class="top-left">
        <div v-if="showName || note" class="file-name">
          <span v-if="showName" class="name-text">{{ item.name }}</span>
          <span v-if="showName && note" class="name-dot">·</span>
          <span v-if="note" class="name-note">{{ note }}</span>
        </div>
        <button
          class="back-btn"
          :class="{ hidden: !controlsVisible }"
          title="Back to folder"
          @click="emit('back'); ($event.currentTarget as HTMLElement).blur()"
        >
          <i class="ph ph-arrow-left" />
        </button>
      </div>
      <video
        ref="video"
        :src="src"
        :loop="settings.video.loop && !floor"
        class="video-el"
        @loadedmetadata="onLoadedMetadata"
        @timeupdate="onTimeUpdate"
        @ended="onEnded"
        @play="playing = true"
        @pause="playing = false"
        @error="onError"
        @pointerdown="onVideoDown"
        @pointerup="endHold"
        @pointercancel="endHold"
        @pointerleave="endHold"
        @click="onVideoClick"
      />
      <div v-if="badge" class="badge-layer">
        <div :key="badge" class="play-badge" :class="badge">
          <i class="ph-fill" :class="badge === 'play' ? 'ph-play' : 'ph-pause'" />
        </div>
      </div>
      <template v-if="!naming && !trim.active.value">
        <button
          class="nav-arrow nav-prev"
          :class="{ hidden: !controlsVisible }"
          :disabled="!hasPrev"
          title="Previous file"
          @click="navClick(-1, $event)"
        >
          <i class="ph ph-caret-left" />
        </button>
        <button
          class="nav-arrow nav-next"
          :class="{ hidden: !controlsVisible }"
          :disabled="!hasNext"
          title="Next file"
          @click="navClick(1, $event)"
        >
          <i class="ph ph-caret-right" />
        </button>
      </template>
    </div>
    <div
      v-if="!failed"
      v-show="!naming"
      class="controls"
      :class="{ hidden: !controlsVisible && !speedMenuOpen && !confirmOpen && !trim.active.value }"
    >
      <ExportPanel
        v-if="trim.active.value"
        v-model:capped="capped"
        :busy="exporter.running.value"
        :percent="exporter.percent.value"
        :output-name="exportName"
        @request-export="onRequestExport"
        @cancel-export="exporter.cancel()"
      />
      <template v-if="trim.active.value">
        <TrimBar
          :trim="trim"
          :current-time="currentTime"
          :size-label="sizeLabel"
          @scrub="onScrub"
        />
      </template>
      <template v-else>
        <div class="time-row">
          <span class="time">{{ formatTime(currentTime) }} / {{ formatTime(duration) }}</span>
        </div>
        <div class="timeline" @click="seekToFraction">
          <div class="track">
            <div class="fill" :style="{ width: progress + '%' }" />
            <div class="knob" :style="{ left: progress + '%' }" />
          </div>
        </div>
      </template>
      <div class="transport">
        <div class="cluster left">
          <span class="confirm-wrap" @pointerdown.stop>
            <button class="tbtn" title="Delete file" @click="requestDelete">
              <i class="ph ph-trash" />
            </button>
            <div v-if="confirmOpen" class="confirm-pop">
              <span class="confirm-text">Are you sure?</span>
              <button class="btn-yes" @click="confirmDelete">Yes</button>
              <button class="btn-no" @click="closeConfirm">No</button>
            </div>
          </span>
          <span class="speed-chip-wrap" @pointerdown.stop>
            <button class="speed-chip" title="Playback speed" @click="toggleSpeedMenu">
              <i class="ph ph-gauge" />
              <span>{{ chipLabel }}</span>
            </button>
            <div v-if="speedMenuOpen" class="speed-menu">
              <button
                v-for="s in SPEEDS"
                :key="s"
                class="speed-opt"
                :class="{ active: s === speed }"
                @click="pickSpeed(s)"
              >
                {{ s }}x
              </button>
            </div>
          </span>
        </div>
        <button class="tbtn skip" :title="`Back ${settings.video.skipStep} seconds`" @click="skip(-1)">
          <span class="skip-wrap">
            <i class="ph ph-arrow-counter-clockwise" />
            <span class="skip-num">{{ settings.video.skipStep }}</span>
          </span>
        </button>
        <button class="play-btn" :title="`Play / pause${keyHint('playPause')}`" @click="togglePlay">
          <i class="ph-fill" :class="playing ? 'ph-pause' : 'ph-play'" />
        </button>
        <button class="tbtn skip" :title="`Forward ${settings.video.skipStep} seconds`" @click="skip(1)">
          <span class="skip-wrap">
            <i class="ph ph-arrow-clockwise" />
            <span class="skip-num">{{ settings.video.skipStep }}</span>
          </span>
        </button>
        <div class="cluster right">
          <button class="tbtn" :title="`Mute${keyHint('mute')}`" @click="toggleMute">
            <i class="ph" :class="muted || volume === 0 ? 'ph-speaker-slash' : 'ph-speaker-high'" />
          </button>
          <input
            class="volume"
            type="range"
            min="0"
            max="1"
            step="0.01"
            :value="muted ? 0 : volume"
            @input="setVolume"
          />
          <button
            class="tbtn"
            :class="{ 'tbtn-active': trim.active.value }"
            title="Trim clip"
            @click="toggleTrim"
          >
            <i class="ph ph-scissors" />
          </button>
          <button class="tbtn" :title="`Fullscreen${keyHint('fullscreen')}`" @click="toggleFullscreen">
            <i class="ph ph-corners-out" />
          </button>
        </div>
      </div>
    </div>
    <div v-if="toast" class="export-toast">{{ toast }}</div>
    <div v-if="naming" class="naming-backdrop" @pointerdown.stop="cancelNaming">
      <div class="naming-modal" @pointerdown.stop>
        <div class="modal-title">
          {{ naming.replace ? "Replace original" : "Save as new clip" }}
        </div>
        <p class="modal-hint">
          {{
            naming.replace
              ? "The original moves to the Recycle Bin and the trimmed clip takes this name."
              : "The trimmed clip is saved next to the original."
          }}
        </p>
        <input
          ref="nameInput"
          v-model="naming.draft"
          class="modal-input"
          spellcheck="false"
          @keydown.enter.prevent="confirmNaming"
          @keydown.esc.prevent="cancelNaming"
        />
        <p v-if="naming.error" class="modal-error">{{ naming.error }}</p>
        <div class="modal-actions">
          <button class="m-btn-outline" @click="cancelNaming">Cancel</button>
          <button class="m-btn-primary" @click="confirmNaming">
            {{ naming.replace ? "Replace" : "Save" }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.video-player {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  background: #0a0b0c;
}
.video-wrap {
  flex: 1;
  min-height: 0;
  position: relative;
}
.video-el {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.top-left {
  position: absolute;
  top: 8px;
  left: 12px;
  z-index: 5;
  max-width: 60%;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  pointer-events: none;
}
.back-btn {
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
.back-btn:hover {
  color: var(--color-accent-300);
  border-color: var(--color-accent-700);
}
.back-btn.hidden {
  opacity: 0;
  pointer-events: none;
}
.file-name {
  max-width: 100%;
  display: flex;
  gap: 6px;
  white-space: nowrap;
  font-size: 12px;
  color: var(--color-neutral-300);
  pointer-events: none;
}
/* a long name gives way so the note stays readable */
.name-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.name-dot,
.name-note {
  flex: none;
  color: var(--color-neutral-500);
}
.badge-layer {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  pointer-events: none;
}
.play-badge {
  width: 76px;
  height: 76px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: #141517b3;
  border: 1px solid var(--color-accent-700);
  color: var(--color-accent-200);
  box-shadow: 0 0 40px color-mix(in oklab, var(--color-accent) 30%, transparent);
  font-size: 26px;
  animation: badge-fade 0.2s ease-out forwards;
}
.play-badge.play {
  padding-left: 3px;
}
@keyframes badge-fade {
  from {
    opacity: 1;
    transform: scale(1);
  }
  to {
    opacity: 0;
    transform: scale(1.15);
  }
}
.nav-arrow {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 5;
  width: 40px;
  height: 62px;
  display: grid;
  place-items: center;
  border-radius: 8px;
  background: #141517b3;
  border: 1px solid var(--color-neutral-900);
  color: var(--color-neutral-400);
  cursor: pointer;
  font-size: 20px;
  transition: opacity 0.2s;
}
.nav-arrow:hover:not(:disabled) {
  color: var(--color-accent-300);
  border-color: var(--color-accent-700);
}
.nav-arrow:disabled {
  opacity: 0.2;
  cursor: default;
}
.nav-arrow.hidden {
  opacity: 0;
  pointer-events: none;
}
.nav-prev {
  left: 14px;
}
.nav-next {
  right: 14px;
}
.video-error {
  flex: 1;
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  padding: 1rem;
}
.video-error .hint {
  color: var(--color-neutral-500);
  max-width: 44ch;
  text-align: center;
}
.controls {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 5;
  padding: 8px 16px 12px;
  background: linear-gradient(180deg, transparent, #0a0b0cd9 55%);
  transition: opacity 0.2s;
}
.controls.hidden {
  opacity: 0;
  pointer-events: none;
}
.timeline {
  position: relative;
  height: 16px;
  display: flex;
  align-items: center;
  cursor: pointer;
}
.track {
  position: relative;
  width: 100%;
  height: 4px;
  border-radius: 3px;
  background: var(--color-neutral-900);
}
.fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  border-radius: 3px;
  background: linear-gradient(90deg, var(--color-accent-600), var(--color-accent));
  pointer-events: none;
}
.knob {
  position: absolute;
  top: 50%;
  width: 11px;
  height: 11px;
  margin-left: -5.5px;
  transform: translateY(-50%);
  border-radius: 50%;
  background: var(--color-accent-200);
  box-shadow: 0 0 10px color-mix(in oklab, var(--color-accent) 70%, transparent);
  pointer-events: none;
}
.transport {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 6px;
}
.cluster {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
}
.cluster.right {
  justify-content: flex-end;
  gap: 8px;
}
.tbtn {
  width: 28px;
  height: 28px;
  flex: none;
  display: grid;
  place-items: center;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--color-neutral-500);
  cursor: pointer;
  font-size: 15px;
}
.cluster.right .tbtn {
  font-size: 16px;
}
.tbtn:hover {
  background: var(--color-neutral-900);
  color: var(--color-text);
}
.speed-chip-wrap {
  position: relative;
  flex: none;
  display: inline-flex;
}
.speed-chip {
  height: 26px;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 0 11px;
  /* pill shape so it sits flush with the round icon buttons */
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--color-neutral-800) 70%, transparent);
  color: var(--color-neutral-400);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  font-family: var(--font-body);
}
.speed-chip i {
  font-size: 13px;
}
.speed-chip-wrap:hover .speed-chip {
  border-color: var(--color-accent-700);
  color: var(--color-accent-200);
}
.speed-chip {
  background: none;
  cursor: pointer;
}
.speed-menu {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 50%;
  transform: translateX(-50%);
  z-index: 8;
  min-width: 68px;
  padding: 4px;
  border-radius: 12px;
  background: #17181af0;
  border: 1px solid var(--color-neutral-800);
  box-shadow: 0 8px 24px #000a;
  backdrop-filter: blur(8px);
}
.speed-opt {
  display: block;
  width: 100%;
  padding: 5px 12px;
  border: none;
  border-radius: 8px;
  background: none;
  color: var(--color-neutral-300);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  font-family: var(--font-body);
  text-align: center;
  cursor: pointer;
}
.speed-opt:hover {
  background: var(--color-neutral-900);
  color: var(--color-text);
}
.speed-opt.active {
  background: var(--color-accent-900);
  color: var(--color-accent-200);
}
.skip .skip-wrap {
  position: relative;
  display: grid;
  place-items: center;
}
.skip {
  width: 32px;
  height: 32px;
  font-size: 21px;
  color: var(--color-neutral-400);
}
.skip .skip-num {
  position: absolute;
  font-size: 6.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  margin-top: 1px;
}
.time-row {
  display: flex;
  justify-content: center;
  margin-bottom: 2px;
}
.time {
  font-size: 12px;
  color: var(--color-neutral-500);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
}
.play-btn {
  width: 34px;
  height: 34px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 50%;
  border: 1px solid var(--color-accent-700);
  background: none;
  color: var(--color-accent-200);
  cursor: pointer;
  font-size: 15px;
}
.play-btn:hover {
  background: var(--color-accent-900);
  border-color: var(--color-accent);
}
.volume {
  width: 88px;
  height: 4px;
  flex: none;
}
.tbtn-active {
  color: var(--color-accent-300);
  background: var(--color-accent-900);
}
.export-toast {
  position: absolute;
  left: 50%;
  bottom: 84px;
  transform: translateX(-50%);
  z-index: 7;
  padding: 5px 12px;
  border-radius: 6px;
  background: var(--color-surface);
  border: 1px solid var(--color-neutral-800);
  color: var(--color-accent-200);
  font-size: 12px;
}
/* naming modal owns the player while open; trim ui hides behind it */
.naming-backdrop {
  position: absolute;
  inset: 0;
  z-index: 30;
  display: grid;
  place-items: center;
  background: #000d;
  backdrop-filter: blur(3px);
}
.naming-modal {
  width: min(380px, 90%);
  padding: 16px;
  border-radius: 12px;
  background: var(--color-surface);
  border: 1px solid var(--color-neutral-800);
  box-shadow: 0 12px 40px #000c;
}
.modal-title {
  font-size: 14px;
  color: var(--color-text);
  margin-bottom: 4px;
}
.modal-hint {
  font-size: 11.5px;
  color: var(--color-neutral-500);
  margin: 0 0 10px;
}
.modal-input {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--color-accent-700);
  background: #101113;
  color: var(--color-text);
  font: inherit;
  outline: none;
}
.modal-error {
  font-size: 11.5px;
  color: #e08585;
  margin: 6px 0 0;
}
.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 12px;
}
.m-btn-primary {
  padding: 5px 14px;
  border-radius: 8px;
  border: 1px solid var(--color-accent);
  background: color-mix(in srgb, var(--color-accent) 18%, transparent);
  color: var(--color-accent-100);
  cursor: pointer;
  font-family: var(--font-body);
  font-size: 12px;
}
.m-btn-primary:hover {
  background: color-mix(in srgb, var(--color-accent) 30%, transparent);
}
.m-btn-outline {
  padding: 5px 14px;
  border-radius: 8px;
  border: 1px solid var(--color-neutral-700);
  background: none;
  color: var(--color-neutral-300);
  cursor: pointer;
  font-family: var(--font-body);
  font-size: 12px;
}
.m-btn-outline:hover {
  border-color: var(--color-accent-700);
  color: var(--color-accent-200);
}
</style>
