import type { InjectionKey } from "vue";
import type { useFileTree } from "./useFileTree";

export type FileTree = ReturnType<typeof useFileTree>;

export const TREE_KEY: InjectionKey<FileTree> = Symbol("file-tree");
