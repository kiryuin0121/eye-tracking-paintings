import type { StandingView } from "@/components/canvas/StandingViewer";
import { STOP_ORDER, WALLS, type WallId, wallRight } from "@/lib/galleryRoom";
import { findPainting } from "@/lib/paintings";
import type { PlacedHanging } from "@/lib/roomLayout";
import type { VirtualSpot } from "@/shaders/virtualLight";

// 止まって鑑賞する作品（目が動く作品の枠）と、その前の鑑賞位置
export type TourStop = {
  id: string;
  // 立つ人の視点の基準（絵の中心と壁の向き、左右の部屋の広さ）
  frame: StandingView;
  // 鑑賞距離（壁から、cm）
  viewingDistance: number;
  // 立ち止まって眺めたあと、近寄って見る距離（cm）
  closeDistance: number;
  // 壁に沿って一周する座標（周長の座標、cm）での絵の中心
  perimeter: number;
  wallId: WallId;
  // 作品を照らすスポットライト
  spot: VirtualSpot;
};

// 部屋の壁を、一周する順（奥 → 右 → 手前 → 左。どの壁でも、壁を向いて右へ進む向き）に並べた周長の座標。
// 各壁の左端（壁を向いて左）から測る
export const PERIMETER = (() => {
  let start = 0;
  const walls = WALLS.map((wall) => {
    const entry = { wall, start };
    start += wall.length;
    return entry;
  });
  return { walls, length: start };
})();

// 周長の座標の点（床の上の x、z）と、その壁の法線
export function perimeterPoint(p: number): {
  x: number;
  z: number;
  normal: [number, number];
} {
  const q = ((p % PERIMETER.length) + PERIMETER.length) % PERIMETER.length;
  const entry =
    PERIMETER.walls.find((w) => q < w.start + w.wall.length) ??
    PERIMETER.walls[PERIMETER.walls.length - 1];
  const { wall } = entry;
  const r = wallRight(wall);
  const t = q - entry.start - wall.length / 2;
  return {
    x: wall.center[0] + r[0] * t,
    z: wall.center[2] + r[2] * t,
    normal: [wall.normal[0], wall.normal[2]],
  };
}

// 立つ人の視点の縦の画角（Scene.tsx の Canvas の fov）
const STANDING_FOV_DEG = 55;
// 近寄った後に、額縁の外形が縦の画角に占める割合
const CLOSE_FRAME_FILL = 0.9;
// 近寄った後に身を乗り出す量のおおよそ（lib/tour/approach.ts の LEAN_FORWARD_CM の中ほど）
const CLOSE_LEAN_CM = 4;

export function tourStops(placed: PlacedHanging[]): TourStop[] {
  return STOP_ORDER.map((id) => {
    const found = placed.find((p) => p.hanging.id === id);
    if (!found) throw new Error(`${id} が展示室にありません`);
    const isMonaLisa = id === "mona-lisa";
    const n = found.wall.normal;
    // 絵の面の中心。モナリザは段階 4 までの座標どおり原点
    const center: [number, number, number] = isMonaLisa
      ? [0, 0, 0]
      : [
          found.frameBack[0] + n[0],
          found.frameBack[1],
          found.frameBack[2] + n[2],
        ];
    // 鑑賞距離: 絵の対角線のおよそ 2.25 倍（モナリザで 2.1m。ユーザーが比較画像から選んだ）。
    // 小さい絵でも 1.2m までは下がる
    const size = found.hanging.sizeCm;
    const viewingDistance = Math.max(
      120,
      Math.hypot(size.width, size.height) * 2.25,
    );
    // 近寄る距離: 身を乗り出した後に、額縁の外形の高さが縦の画角の 9 割になる距離（額縁の端が画面の縁とちょうど
    // 重なると、偶然の切り取りに見えるため。2026-12-12 の構図の批評）。立つ人の視点の最短 100cm より寄らない
    const fitDistance =
      found.frameOuter.height /
        2 /
        Math.tan(((STANDING_FOV_DEG / 2) * Math.PI) / 180) /
        CLOSE_FRAME_FILL +
      CLOSE_LEAN_CM;
    const closeDistance = Math.min(viewingDistance, Math.max(100, fitDistance));
    const entry = PERIMETER.walls.find((w) => w.wall.id === found.wall.id);
    if (!entry) throw new Error(`${found.wall.id} の壁がありません`);
    // 顔（描かれた両目の中点）の位置。近寄るとき、見る先を絵の中心から顔へ移す
    // （肖像画を見る人の視線は、目と顔に集まる）。絵の面の上で、見る人から見て右が正
    const painting = findPainting(id);
    const { rect, width: cropW, height: cropH } = painting.eyeRegion;
    const eyeU =
      painting.eyes.reduce(
        (sum, eye) => sum + rect.x + (eye.iris.x / cropW) * rect.width,
        0,
      ) / painting.eyes.length;
    const eyeV =
      painting.eyes.reduce(
        (sum, eye) => sum + rect.y + (eye.iris.y / cropH) * rect.height,
        0,
      ) / painting.eyes.length;
    const right = (eyeU - 0.5) * size.width;
    const up = (0.5 - eyeV) * size.height;
    const face: [number, number, number] = [
      center[0] + Math.cos(found.yaw) * right,
      center[1] + up,
      center[2] - Math.sin(found.yaw) * right,
    ];
    return {
      id,
      frame: {
        center,
        yaw: found.yaw,
        face,
        // 絵の中心から、壁の左右の端（部屋の角）までの距離
        sideRoomCm: [
          found.wall.length / 2 + found.hanging.along,
          found.wall.length / 2 - found.hanging.along,
        ] as [number, number],
      },
      viewingDistance,
      closeDistance,
      perimeter: entry.start + found.wall.length / 2 + found.hanging.along,
      wallId: found.wall.id,
      spot: found.spot,
    };
  });
}
