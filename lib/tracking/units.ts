// 画面とカメラについての仮定の値。ブラウザは画面の実寸もカメラの画角も教えてくれないため。
// ずれの影響: 見ている人の「方向（角度）」は画角だけで決まり、距離の誤差を受けない。
// 画面の実寸と距離の誤差は、主に視差の強さと、カメラと絵の目の位置の差の補正に効く。
export type DisplayAssumptions = {
  // CSS px 1 つあたりの実寸（cm）
  cmPerCssPx: number;
  // カメラの水平方向の画角（度）
  cameraHFovDeg: number;
};

export function isCoarsePointer(): boolean {
  return window.matchMedia("(pointer: coarse)").matches;
}

export function defaultAssumptions(): DisplayAssumptions {
  return isCoarsePointer()
    ? { cmPerCssPx: 0.018, cameraHFovDeg: 70 } // スマホ: 前面カメラは広角
    : { cmPerCssPx: 0.025, cameraHFovDeg: 60 }; // PC: 一般的な Web カメラ
}

// 人の虹彩の直径はほぼ一定（約 11.7mm）。画像上の大きさから距離を出すのに使う
export const IRIS_DIAMETER_CM = 1.17;
