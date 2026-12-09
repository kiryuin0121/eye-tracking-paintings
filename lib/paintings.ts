import monaLisa from "@/data/paintings/mona-lisa.json";

// 画像の左上を原点とした 0〜1 の範囲
export type NormalizedRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

// 目の位置。目元の画像の左上を原点とした px
export type EyeGeometry = {
  // imageLeft は画像の左側に写る目（描かれた人物の右目）
  side: "imageLeft" | "imageRight";
  iris: { x: number; y: number; radius: number };
  // 目の開いた範囲（楕円）
  opening: { x: number; y: number; radiusX: number; radiusY: number };
  // まぶたの線（3 次ベジェ）。corners は目尻と目頭で、3 本の線が共有する。
  // upper / lower は開いた状態の上下のまぶた、closed は閉じきったときの上まぶた。各 2 つの制御点
  lids?: {
    corners: Point[];
    upper: Point[];
    lower: Point[];
    closed: Point[];
  };
  // 動く虹彩の層（tools/paintings/eye_layers.py）。x, y は目元の画像での左上の位置、size は一辺の px
  irisLayer?: { file: string; x: number; y: number; size: number };
  // 虹彩の中心を置いても形が崩れない横の範囲（目元の画像の px）。段階 4 で可動範囲を決める目安
  safeRange?: { minX: number; maxX: number };
};

// [x, y]。JSON から読むので配列の型にしておく
type Point = number[];

// 目元を動かすための層（段階 3。tools/paintings/eye_layers.py）
// 色 = なめらかな成分 L × 細かい成分の比 R。動くのは L だけで、R は表面に固定する（ひびは虹彩と一緒に滑らない）
// 合成の順: 下地 under × ratio → 虹彩（自分の粒を持つ RGBA）→ まぶた（low を下ろす。× lidRatio）→ × strong
// 比の画像は 0〜2 を 0〜1 に詰めて保存してある（読んだら 2 倍する）
export type EyeLayers = {
  under: string;
  ratio: string;
  // 白い傷と線状のひび。どの層の上でも元の位置に掛かる
  strong: string;
  // 閉じたまぶたが覆う所の比（頬のひびの網を写したもの）
  lidRatio: string;
  // まぶたを下ろすときに読む、元のなめらかな成分
  low: string;
  lidBandPx: number;
  lidSkinPx: number;
  lidEdgeInsetPx: number;
  lidEdgeSoftPx: number;
  // 閉じるときに伸ばす肌を、閉じる線に向かって暗くする割合
  lidRoundShade: number;
  // 白い傷（元の色のまま上に重ねる RGBA）
  scratch: string;
  visibleSoftTopPx: number;
  visibleSoftBottomPx: number;
};

// 1 枚の絵の設定。tools/paintings/prepare.py が data/paintings/<id>.json に書き出す
export type Painting = {
  id: string;
  title: string;
  artist: string;
  source: { url: string; license: string };
  physicalSizeCm: { width: number; height: number };
  // 元画像（と目元の画像）の 1cm あたりの px
  pxPerCm: number;
  eyes: EyeGeometry[];
  base: { file: string; width: number; height: number };
  eyeRegion: {
    file: string;
    width: number;
    height: number;
    rect: NormalizedRect;
  };
  eyeLayers?: EyeLayers;
};

// 展示する順番。真珠の耳飾りの少女と kiritan は段階 9・10 で足す
export const paintings: Painting[] = [monaLisa as Painting];

export function findPainting(id: string | null): Painting {
  return paintings.find((p) => p.id === id) ?? paintings[0];
}

// ひび割れの凹凸の法線マップ（tools/paintings/make_craquelure_normal.py が書き出す）
export function craquelureNormalFile(painting: Painting): string {
  return `/paintings/${painting.id}/craquelure-normal.webp`;
}
