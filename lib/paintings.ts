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
