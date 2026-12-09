import {
  DOORWAY,
  ROOM,
  SCONCE_HEIGHT_CM,
  WALLS,
  type Wall,
  wallToWorld,
} from "@/lib/galleryRoom";
import type { PlacedHanging } from "@/lib/roomLayout";

// 壁付けの 2 灯のブラケット（tools/lighting/build_sconce.py）の置き場所。
// 実際の美術館と同じく、絵の掛け方が先で、照明は後から空いた所に付ける:
// 絵と絵（または入口・部屋の角）の間の、ブラケットが余裕を持って収まる隙間にだけ置く。
// 隙間の幅は壁ごとに違うので、間隔は規則的にならない（ユーザーの判定: 規則的すぎる配置は不自然）

// ブラケットの幅（笠の外まで、cm）と、絵や角との間に空ける余白
export const SCONCE_WIDTH_CM = 55;
// 笠を透けた電球の光の色（暖かい白熱灯）
export const SCONCE_LIGHT_COLOR = "#ffc68c";
const CLEARANCE_CM = 30;
const CORNER_MARGIN_CM = 50;

export type PlacedSconce = {
  wall: Wall;
  // 壁の中心から右への距離と、笠の中心の床からの高さ（cm）
  along: number;
  height: number;
};

type Span = { from: number; to: number; top: number };

export function placeSconces(placed: PlacedHanging[]): PlacedSconce[] {
  const result: PlacedSconce[] = [];
  for (const wall of WALLS) {
    const spans: Span[] = placed
      .filter((p) => p.wall.id === wall.id)
      .map((p) => {
        const width = p.panel?.width ?? p.frameOuter.width;
        const height = p.panel?.height ?? p.frameOuter.height;
        const [along, up] = p.wallCenter;
        return {
          from: along - width / 2,
          to: along + width / 2,
          top: ROOM.height / 2 + up + height / 2,
        };
      });
    if (wall.id === "front") {
      spans.push({
        from: -DOORWAY.width / 2 - 20,
        to: DOORWAY.width / 2 + 20,
        top: DOORWAY.height,
      });
    }
    spans.sort((a, b) => a.from - b.from);
    const end = wall.length / 2 - CORNER_MARGIN_CM;
    const bounds: Span[] = [
      { from: -end, to: -end, top: 0 },
      ...spans,
      { from: end, to: end, top: 0 },
    ];
    for (let i = 0; i + 1 < bounds.length; i++) {
      const left = bounds[i];
      const right = bounds[i + 1];
      const gap = right.from - left.to;
      if (gap < SCONCE_WIDTH_CM + CLEARANCE_CM * 2) continue;
      result.push({
        wall,
        along: (left.to + right.from) / 2,
        height: SCONCE_HEIGHT_CM,
      });
    }
  }
  return result;
}

// ブラケットの笠から壁に広がる光の扇（上と下）。壁紙のシェーダーに、絵の光だまりと同じ形で焼き込む。
// 笠の中心は壁から 12cm 手前。光は笠の上下の口から、壁に沿って広がる
const SHADE_OUT_CM = 12;
const SHADE_HALF_HEIGHT_CM = 8;
// 批評役 2 体の合意: 笠は控えめにし、余白は壁に広がる光で埋める。下は絵の光だまりと重なるので弱く
const UP_INTENSITY = 5800;
const DOWN_INTENSITY = 1000;

export function sconceWallPools(sconces: PlacedSconce[], wallId: string) {
  return sconces
    .filter((s) => s.wall.id === wallId)
    .flatMap((s) => {
      const up = s.height - ROOM.height / 2;
      const center: [number, number] = [s.along, up];
      // 影を落とす額縁は無い（大きさ 0 だと影の計算が 0 で割られるので、小さな値にして影の強さを 0 に）
      const frame = { center, width: 2, height: 2 };
      const shadow = { offsetX: 0, offsetY: 0, softness: 1, strength: 0 };
      // 2 灯なので、笠は左右に分かれている（幅の 3 割ずつ外）
      return [-1, 1].flatMap((side) => {
        const along = s.along + side * SCONCE_WIDTH_CM * 0.3;
        const at = (dy: number, out: number) =>
          wallToWorld(s.wall, s.wall.center, [along, up + dy, out]);
        const make = (dir: 1 | -1, intensity: number) => ({
          spot: {
            position: at(dir * SHADE_HALF_HEIGHT_CM, SHADE_OUT_CM),
            target: at(dir * 200, SHADE_OUT_CM * 0.5),
            angle: 0.95,
            // 笠の口から出る光が壁に描く縁（双曲線）が読める程度のぼかし
            penumbra: 0.5,
            intensity,
            color: SCONCE_LIGHT_COLOR,
          },
          frame,
          shadow,
        });
        return [make(1, UP_INTENSITY), make(-1, DOWN_INTENSITY)];
      });
    });
}
