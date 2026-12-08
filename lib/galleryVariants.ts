import type { DamaskWallStyle } from "@/shaders/damaskWall";

// 段階 2 で比べた、空間の方向性の案。参考画像は docs/references/
// 段階 2 の判定（2026-12-08）: C を採用。額縁と背景のコントラストが一番映える
export type GalleryVariant = {
  id: string;
  label: string;
  wall: DamaskWallStyle;
  // 台座の色と粗さ（凹凸の無い艶消しの板）
  panel: { color: string; roughness: number };
  // スポットライト
  spot: {
    color: string;
    intensity: number;
    // 光の広がり（額縁の半対角線に対する倍率）と、縁のぼかし（0〜1）
    spread: number;
    // 主役の外へ漏れる光の強さ（主役に対する割合）。額縁を囲む光輪になる
    spill: number;
    penumbra: number;
  };
  // 壁全体を上から広く照らす光（ウォールウォッシャー）の強さ。壁紙の柄の艶を見せる
  wallWash: number;
  // 部屋全体の明るさ（環境光）と、映り込みの強さ
  ambient: number;
  environment: number;
};

export const galleryVariants: GalleryVariant[] = [
  {
    id: "a",
    label: "A: 参考 1（青灰色の壁紙、はっきりした柄）",
    wall: {
      ground: "#1c2430",
      pattern: "#6f7c90",
      groundRoughness: 0.95,
      patternRoughness: 0.5,
      bump: 0.6,
    },
    panel: { color: "#1b2a5a", roughness: 0.95 },
    spot: {
      color: "#ffe9cf",
      intensity: 3.4,
      spread: 1.7,
      penumbra: 0.9,
      spill: 0.15,
    },
    wallWash: 1.1,
    ambient: 0.08,
    environment: 0.18,
  },
  {
    id: "b",
    label: "B: 参考 3（台座と同系の青、柄は控えめ）",
    wall: {
      ground: "#18264d",
      pattern: "#2f4378",
      groundRoughness: 0.95,
      patternRoughness: 0.4,
      bump: 0.5,
    },
    panel: { color: "#14225a", roughness: 0.95 },
    spot: {
      color: "#fff2e2",
      intensity: 3.6,
      spread: 1.45,
      penumbra: 0.95,
      spill: 0.15,
    },
    wallWash: 0.9,
    ambient: 0.05,
    environment: 0.15,
  },
  {
    id: "c",
    label: "C: 参考 2（暗い部屋、絵に光を集める）",
    wall: {
      // 色は実物並みの灰みの濃紺にし、暗さは照度で作る（色を暗くすると艶も陰影も見えなくなる）
      ground: "#1b2130",
      pattern: "#303b55",
      groundRoughness: 0.92,
      patternRoughness: 0.42,
      bump: 1,
    },
    // 台座は壁より一段明るく、青さを残す（明るさの順: 額縁と絵 ＞ 台座 ＞ 壁）
    panel: { color: "#25335c", roughness: 0.9 },
    spot: {
      color: "#fff4e6",
      intensity: 3.0,
      // 光だまりを額縁に寄せ、台座の上から下・中央から外への濃淡を読ませる（round 5 の批評）
      spread: 1.25,
      penumbra: 0.9,
      spill: 0.22,
    },
    wallWash: 0.8,
    ambient: 0.26,
    environment: 0.55,
  },
];

export const ADOPTED_VARIANT_ID = "c";

export function findGalleryVariant(id: string | null): GalleryVariant {
  return (
    galleryVariants.find((v) => v.id === id) ??
    galleryVariants.find((v) => v.id === ADOPTED_VARIANT_ID) ??
    galleryVariants[0]
  );
}
