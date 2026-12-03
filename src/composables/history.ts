import { computed, ref } from "vue";
import { parentDir } from "./pathUtils";

export type Location =
  | { kind: "drives" }
  | { kind: "folder"; path: string }
  | { kind: "file"; path: string };

export const HISTORY_CAP = 100;

export function sameLocation(a: Location | null, b: Location | null): boolean {
  if (!a || !b) return a === b;
  if (a.kind !== b.kind) return false;
  return a.kind === "drives" || a.path === (b as { path: string }).path;
}

export function createHistory() {
  const entries = ref<Location[]>([]);
  const cursor = ref(-1);

  const current = computed(() => entries.value[cursor.value] ?? null);
  const canBack = computed(() => cursor.value > 0);
  const canForward = computed(() => cursor.value < entries.value.length - 1);

  function trim() {
    let drop = Math.max(0, entries.value.length - HISTORY_CAP);
    // a file never starts the list
    while (entries.value[drop]?.kind === "file" && drop < entries.value.length - 1) drop++;
    if (drop > 0) {
      entries.value.splice(0, drop);
      cursor.value = Math.max(0, cursor.value - drop);
    }
  }

  function push(loc: Location) {
    if (sameLocation(current.value, loc)) return;
    entries.value.splice(cursor.value + 1);
    entries.value.push(loc);
    cursor.value = entries.value.length - 1;
    trim();
  }

  function openFile(path: string) {
    const dir: Location = { kind: "folder", path: parentDir(path) };
    if (!sameLocation(current.value, dir)) push(dir);
    push({ kind: "file", path });
  }

  function replace(loc: Location) {
    if (cursor.value < 0) return push(loc);
    entries.value[cursor.value] = loc;
  }

  function removeCurrent() {
    if (cursor.value < 0) return;
    entries.value.splice(cursor.value, 1);
    cursor.value = Math.min(cursor.value - 1, entries.value.length - 1);
    if (cursor.value < 0 && entries.value.length > 0) cursor.value = 0;
  }

  function back(): Location | null {
    if (!canBack.value) return null;
    cursor.value--;
    return current.value;
  }

  function forward(): Location | null {
    if (!canForward.value) return null;
    cursor.value++;
    return current.value;
  }

  function reset(locs: Location[]) {
    entries.value = [...locs];
    cursor.value = locs.length - 1;
    trim();
  }

  return { current, canBack, canForward, push, openFile, replace, removeCurrent, back, forward, reset };
}
