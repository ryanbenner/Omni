import { reactive, watch, type WatchStopHandle } from "vue";
import { SPEEDS } from "./videoControls";
import { defaultKeybinds, findConflict, validateKeybinds, type Keybinds } from "./keybinds";
import { SORT_MODES, type SortMode } from "./sortOrder";

export type ZoomStep = "fine" | "normal" | "coarse";
export const ZOOM_STEP_NAMES: readonly ZoomStep[] = ["fine", "normal", "coarse"];

export type LaunchMode = "home" | "folder" | "file" | "drives";
export const LAUNCH_MODES: readonly LaunchMode[] = ["home", "folder", "file", "drives"];

export const SKIP_STEPS: readonly number[] = [3, 5, 10, 15];
// 0 turns hold-to-speed-up off
export const HOLD_RATES: readonly number[] = [1.5, 2, 3, 0];
// 0 never hides the controls on a timer
export const HIDE_DELAYS_MS: readonly number[] = [1500, 2500, 4000, 8000, 0];

export interface Settings {
  general: {
    sidebarAtLaunch: boolean;
    offerResume: boolean;
    wrapAround: boolean;
    showHidden: boolean;
    launch: LaunchMode;
    homeFolder: string | null;
    confirmDelete: boolean;
    openPinFirst: boolean;
    purpleFolders: boolean;
    sortBy: SortMode;
  };
  video: {
    defaultSpeed: number; // member of SPEEDS
    persistentVolume: boolean;
    volume: number; // 0..1
    muted: boolean;
    clipCapMb: number;
    skipStep: number; // member of SKIP_STEPS
    startPaused: boolean;
    loop: boolean;
    holdRate: number; // member of HOLD_RATES
    hideControlsMs: number; // member of HIDE_DELAYS_MS
    capByDefault: boolean;
  };
  image: { zoomStep: ZoomStep };
  collage: { memoryCapGb: number; jpgQuality: number };
  keybinds: Keybinds;
}

// every default is the value the code hardcoded before settings existed,
// except offerResume, which starts off, and skipStep, which the skip buttons
// shared at 10 while the arrow keys used 5
export const DEFAULTS: Settings = {
  general: {
    sidebarAtLaunch: true,
    offerResume: false,
    wrapAround: false,
    showHidden: false,
    launch: "home",
    homeFolder: null,
    confirmDelete: true,
    openPinFirst: false,
    purpleFolders: false,
    sortBy: "az",
  },
  video: {
    defaultSpeed: 1,
    persistentVolume: false,
    volume: 1,
    muted: false,
    clipCapMb: 50,
    skipStep: 5,
    startPaused: false,
    loop: false,
    holdRate: 2,
    hideControlsMs: 2500,
    capByDefault: false,
  },
  image: { zoomStep: "normal" },
  collage: { memoryCapGb: 6, jpgQuality: 92 },
  keybinds: defaultKeybinds(),
};

// integer fields shown as number inputs; the loader and SettingNumber both read this
export const RANGES = {
  "video.clipCapMb": { min: 10, max: 100 },
  "collage.memoryCapGb": { min: 1, max: 32 },
  "collage.jpgQuality": { min: 50, max: 100 },
} as const;
export type RangeKey = keyof typeof RANGES;

const KEY = "mv-settings";

export const settings: Settings = reactive(structuredClone(DEFAULTS));

const isBool = (v: unknown): v is boolean => typeof v === "boolean";

function inRange(v: unknown, key: RangeKey): v is number {
  const r = RANGES[key];
  return Number.isInteger(v) && (v as number) >= r.min && (v as number) <= r.max;
}

function section(saved: Record<string, unknown>, name: string): Record<string, unknown> {
  const v = saved[name];
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
}

// each field accepts only a well-typed, in-range value; anything else keeps its default
function apply(saved: unknown) {
  if (typeof saved !== "object" || saved === null) return;
  const s = saved as Record<string, unknown>;
  const g = section(s, "general");
  const v = section(s, "video");
  const i = section(s, "image");
  const c = section(s, "collage");
  if (isBool(g.sidebarAtLaunch)) settings.general.sidebarAtLaunch = g.sidebarAtLaunch;
  if (isBool(g.offerResume)) settings.general.offerResume = g.offerResume;
  if (isBool(g.wrapAround)) settings.general.wrapAround = g.wrapAround;
  if (isBool(g.showHidden)) settings.general.showHidden = g.showHidden;
  if (typeof g.launch === "string" && LAUNCH_MODES.includes(g.launch as LaunchMode)) {
    settings.general.launch = g.launch as LaunchMode;
  } else if (g.reopen === "off") {
    // the old reopen setting, before launch existed
    settings.general.launch = "home";
  } else if (g.reopen === "folder" || g.reopen === "file") {
    settings.general.launch = g.reopen;
  }
  if (typeof g.homeFolder === "string" && g.homeFolder !== "") settings.general.homeFolder = g.homeFolder;
  if (isBool(g.confirmDelete)) settings.general.confirmDelete = g.confirmDelete;
  if (isBool(g.openPinFirst)) settings.general.openPinFirst = g.openPinFirst;
  if (isBool(g.purpleFolders)) settings.general.purpleFolders = g.purpleFolders;
  if (SORT_MODES.includes(g.sortBy as SortMode)) settings.general.sortBy = g.sortBy as SortMode;
  if (typeof v.defaultSpeed === "number" && SPEEDS.includes(v.defaultSpeed)) {
    settings.video.defaultSpeed = v.defaultSpeed;
  }
  if (isBool(v.persistentVolume)) settings.video.persistentVolume = v.persistentVolume;
  if (typeof v.volume === "number" && Number.isFinite(v.volume) && v.volume >= 0 && v.volume <= 1) {
    settings.video.volume = v.volume;
  }
  if (isBool(v.muted)) settings.video.muted = v.muted;
  if (inRange(v.clipCapMb, "video.clipCapMb")) settings.video.clipCapMb = v.clipCapMb;
  if (typeof v.skipStep === "number" && SKIP_STEPS.includes(v.skipStep)) settings.video.skipStep = v.skipStep;
  if (isBool(v.startPaused)) settings.video.startPaused = v.startPaused;
  if (isBool(v.loop)) settings.video.loop = v.loop;
  if (typeof v.holdRate === "number" && HOLD_RATES.includes(v.holdRate)) settings.video.holdRate = v.holdRate;
  if (typeof v.hideControlsMs === "number" && HIDE_DELAYS_MS.includes(v.hideControlsMs)) {
    settings.video.hideControlsMs = v.hideControlsMs;
  }
  if (isBool(v.capByDefault)) settings.video.capByDefault = v.capByDefault;
  if (typeof i.zoomStep === "string" && ZOOM_STEP_NAMES.includes(i.zoomStep as ZoomStep)) {
    settings.image.zoomStep = i.zoomStep as ZoomStep;
  }
  if (inRange(c.memoryCapGb, "collage.memoryCapGb")) settings.collage.memoryCapGb = c.memoryCapGb;
  if (inRange(c.jpgQuality, "collage.jpgQuality")) settings.collage.jpgQuality = c.jpgQuality;
  Object.assign(settings.keybinds, validateKeybinds(s.keybinds));
}

function save(): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
    return true;
  } catch {
    // storage unavailable: settings just do not persist
    return false;
  }
}

let stopSaving: WatchStopHandle | null = null;

// resets to defaults, applies the save, then starts persisting; the watch is
// registered last so loading only writes for the one-time side-button change
export function loadSettings() {
  stopSaving?.();
  Object.assign(settings, structuredClone(DEFAULTS));
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) apply(JSON.parse(raw));
    // marked done only once the change is stored, or it would never be retried
    if (localStorage.getItem(SIDE_BUTTONS_KEY) === null && (!raw || giveSideButtons())) {
      localStorage.setItem(SIDE_BUTTONS_KEY, "1");
    }
  } catch {
    // unreadable save: defaults
  }
  stopSaving = watch(settings, save, { deep: true });
}

// saves from before side buttons were binds hold back and forward unset;
// they get the buttons once, unless a button already does something else.
// written straight away, or the next load would see them unset again
const SIDE_BUTTONS_KEY = "mv-side-buttons";
function giveSideButtons(): boolean {
  let changed = false;
  for (const [id, key] of [["back", "Mouse4"], ["forward", "Mouse5"]] as const) {
    if (settings.keybinds[id] !== null || findConflict(settings.keybinds, id, key)) continue;
    settings.keybinds[id] = key;
    changed = true;
  }
  return !changed || save();
}
