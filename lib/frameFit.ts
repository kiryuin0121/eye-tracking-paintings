// 額縁を絵の大きさと比率に合わせる（9 スライスの考え方）。
// 角と、辺の中央の飾りは伸ばさず、その間の「飾りの無いまっすぐな部分」だけを伸び縮みさせる。
// まっすぐなモールディングは長さ方向に同じ断面が続くので、長さ方向に伸ばしても目立ちにくい

// 額縁のモデル（Poly Haven Fancy Picture Frame 02）の寸法。単位は m（モデルの単位）
export const FANCY_FRAME_02 = {
  url: "/models/fancy-frame-02/fancy-frame-02.gltf",
  // 元の絵（canvas）の範囲。新しい絵はここに収める
  canvas: { width: 0.392, height: 0.4995, centerY: -0.00415, z: 0.00935 },
  // 額縁の外形
  outer: { width: 0.6606, height: 0.771 },
  // 飾りの無いまっすぐな区間（頂点の分布から調べた値）
  plainX: [
    [-0.11, -0.042],
    [0.042, 0.11],
  ] as const,
  plainY: [
    [-0.153, -0.054],
    [0.054, 0.153],
  ] as const,
} as const;

export type FrameModel = typeof FANCY_FRAME_02;

export type FrameFit = {
  // モデル（m）から cm への倍率（一様）
  scale: number;
  // 一様に拡大したあと、まっすぐな区間で足す長さ（モデルの単位 m。正で伸ばす）
  extraX: number;
  extraY: number;
  // 額縁の外形の大きさ（cm）
  outerCm: { width: number; height: number };
};

// 絵の実寸（cm）に合わせる倍率と伸び縮みを決める。
// 比率の差は、伸ばす方向（縦長の絵なら縦）だけで吸収する（縮めると飾りが詰まって見えるため）
export function fitFrame(
  model: FrameModel,
  paintingCm: { width: number; height: number },
): FrameFit {
  const canvasRatio = model.canvas.width / model.canvas.height;
  const paintingRatio = paintingCm.width / paintingCm.height;

  let scale: number;
  let extraX = 0;
  let extraY = 0;
  if (paintingRatio < canvasRatio) {
    // 絵のほうが縦長: 横で合わせ、縦を伸ばす
    scale = paintingCm.width / (model.canvas.width * 100);
    extraY = paintingCm.height / (scale * 100) - model.canvas.height;
  } else {
    // 絵のほうが横長: 縦で合わせ、横を伸ばす
    scale = paintingCm.height / (model.canvas.height * 100);
    extraX = paintingCm.width / (scale * 100) - model.canvas.width;
  }

  return {
    scale: scale * 100,
    extraX,
    extraY,
    outerCm: {
      width: (model.outer.width + extraX) * scale * 100,
      height: (model.outer.height + extraY) * scale * 100,
    },
  };
}

// 1 つの座標を、2 つのまっすぐな区間で伸ばす（負の側と正の側で半分ずつ）
export function stretchCoordinate(
  v: number,
  zones: readonly (readonly [number, number])[],
  extra: number,
): number {
  if (extra === 0) return v;
  const half = extra / 2;
  const [[a1, b1], [a2, b2]] = zones;
  if (v < a1) return v - half;
  if (v <= b1) return v - (half * (b1 - v)) / (b1 - a1);
  if (v < a2) return v;
  if (v <= b2) return v + (half * (v - a2)) / (b2 - a2);
  return v + half;
}
