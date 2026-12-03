import { invoke } from "@tauri-apps/api/core";
import { message } from "@tauri-apps/plugin-dialog";

export async function copyFile(path: string): Promise<void> {
  try {
    await invoke("copy_file_to_clipboard", { path });
  } catch (e) {
    await message(String(e), { title: "Copy failed", kind: "error" });
  }
}

export async function copyPath(path: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(path);
  } catch (e) {
    await message(String(e), { title: "Copy failed", kind: "error" });
  }
}

export async function deletePath(path: string): Promise<boolean> {
  try {
    await invoke("delete_file", { path });
    return true;
  } catch (e) {
    await message(String(e), { title: "Delete failed", kind: "error" });
    return false;
  }
}

export async function renamePath(path: string, newName: string): Promise<string | null> {
  try {
    return await invoke<string>("rename_file", { path, newName });
  } catch (e) {
    await message(String(e), { title: "Rename failed", kind: "error" });
    return null;
  }
}
