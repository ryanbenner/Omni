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
  return trashWith("delete_file", path);
}

// refused by the backend unless the folder holds nothing at all
export async function deleteEmptyFolder(path: string): Promise<boolean> {
  return trashWith("delete_empty_folder", path);
}

async function trashWith(cmd: string, path: string): Promise<boolean> {
  try {
    await invoke(cmd, { path });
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
