export type SortMode = "az" | "recent";
export const SORT_MODES: readonly SortMode[] = ["az", "recent"];

// number-aware and case-blind, so "clip 2" comes before "Clip 10"
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function byName(a: { path: string; name: string }, b: { path: string; name: string }): number {
  return collator.compare(a.name, b.name) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export function sortFiles<T extends { path: string; name: string; mtime: number }>(
  items: readonly T[],
  mode: SortMode,
): T[] {
  const out = [...items];
  return mode === "az" ? out.sort(byName) : out.sort((a, b) => b.mtime - a.mtime || byName(a, b));
}

// folders with no date (nothing to date them by) follow the dated ones
export function sortFolders<T extends { path: string; name: string }>(
  folders: readonly T[],
  mode: SortMode,
  latest: (path: string) => number | null,
): T[] {
  const out = [...folders];
  if (mode === "az") return out.sort(byName);
  return out.sort((a, b) => {
    const da = latest(a.path);
    const db = latest(b.path);
    if (da !== null && db !== null && da !== db) return db - da;
    if ((da === null) !== (db === null)) return da === null ? 1 : -1;
    return byName(a, b);
  });
}
