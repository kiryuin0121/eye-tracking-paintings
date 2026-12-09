import built from "@/public/models/green-man/frames.json";

// 彫刻の 1 辺のスキャンから組み立てた額縁の設定（tools/frames/build_rail_frame.py が書き出す）
export type RailFrameMeta = {
  id: string;
  file: string;
  // 額縁の外形（cm）
  outerCm: { width: number; height: number };
  // 絵の見える範囲（cm）。内側の縁の際
  sightCm: { width: number; height: number };
  // 内側の縁の頂の高さ（cm、絵の面から）。絵の縁に落ちる影の幅を決める
  lipHeightCm: number;
  // 額縁の裏の z と、いちばん手前の z（cm、絵の面が z = 0）
  backZ: number;
  frontZ: number;
  triangles: number;
};

export const GREEN_MAN = {
  // 元素材: "Antique Picture Frame, Green Man" by MattMakesSwords - Scans, CC BY 4.0
  credit:
    'This work is based on "Antique Picture Frame, Green Man" by MattMakesSwords - Scans, licensed under CC-BY-4.0',
  textures: {
    color: "/models/green-man/textures/rail_color.webp",
    normal: "/models/green-man/textures/rail_normal.webp",
    ao: "/models/green-man/textures/rail_ao.webp",
  },
  // スキャンの色の明るさの中央値（リニア）。くすみのむらの基準（tools/frames/prepare_rail_textures.py が測る）
  scanMedianLuminance: built.scanMedianLuminance ?? 0.05,
  frames: built.frames as RailFrameMeta[],
};

export function findRailFrame(paintingId: string): RailFrameMeta | null {
  return GREEN_MAN.frames.find((frame) => frame.id === paintingId) ?? null;
}
