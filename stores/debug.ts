import { create } from "zustand";

// 目ごとの確認用の値
export type EyeDebug = {
  // 絵の目から見た、見ている点の角度（度。右と上が正）
  yawDeg: number;
  pitchDeg: number;
  // 横のずれ（目元の画像の px）。wanted は計算した量、applied は上限をかけたあとの量
  wantedX: number;
  appliedX: number;
};

// 確認用の表示（?debug）に出す値。Canvas の中から書き込み、外の HTML で読む
type DebugState = {
  backend: string;
  fps: number;
  textures: number;
  eyes: EyeDebug[];
  // 絵の視線の状態（段階 7）
  gazeState: string;
  set: (values: Partial<Omit<DebugState, "set">>) => void;
};

export const useDebugStore = create<DebugState>((set) => ({
  backend: "-",
  fps: 0,
  textures: 0,
  eyes: [],
  gazeState: "-",
  set: (values) => set(values),
}));
