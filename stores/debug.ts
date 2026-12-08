import { create } from "zustand";

// 確認用の表示（?debug）に出す値。Canvas の中から書き込み、外の HTML で読む
type DebugState = {
  backend: string;
  fps: number;
  textures: number;
  set: (values: Partial<Omit<DebugState, "set">>) => void;
};

export const useDebugStore = create<DebugState>((set) => ({
  backend: "-",
  fps: 0,
  textures: 0,
  set: (values) => set(values),
}));
