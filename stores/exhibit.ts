import { create } from "zustand";

// 展示の入場の状態。Canvas の中（描画の準備ができたか）と外の HTML（ローディング画面、BGM）で共有する
type ExhibitState = {
  // 素材の読み込みとシェーダーの準備が終わり、描画が落ち着いた
  ready: boolean;
  // 入場した（ローディング画面を閉じた）。ブラウザは操作の後でないと音を鳴らせないので、BGM はここから始める
  entered: boolean;
  setReady: () => void;
  enter: () => void;
};

export const useExhibitStore = create<ExhibitState>((set) => ({
  ready: false,
  entered: false,
  setReady: () => set({ ready: true }),
  enter: () => set({ entered: true }),
}));
