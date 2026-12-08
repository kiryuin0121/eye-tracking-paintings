import monaLisa from "@/data/paintings/mona-lisa.json";

// 画像の左上を原点とした 0〜1 の範囲
export type NormalizedRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

// 1 枚の絵の設定。tools/paintings/prepare.py が data/paintings/<id>.json に書き出す
export type Painting = {
  id: string;
  title: string;
  artist: string;
  source: { url: string; license: string };
  physicalSizeCm: { width: number; height: number };
  base: { file: string; width: number; height: number };
  eyeRegion: {
    file: string;
    width: number;
    height: number;
    rect: NormalizedRect;
  };
};

// 展示する順番。真珠の耳飾りの少女と kiritan は段階 9・10 で足す
export const paintings: Painting[] = [monaLisa];

export function findPainting(id: string | null): Painting {
  return paintings.find((p) => p.id === id) ?? paintings[0];
}
