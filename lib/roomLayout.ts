import {
  BACK_WALL_Z,
  findWall,
  HANGINGS,
  type Hanging,
  hangingPlacement,
  hangingSpotGeometry,
  WALLS,
  type Wall,
  type WallId,
  wallToWorld,
} from "@/lib/galleryRoom";
import type { GalleryVariant } from "@/lib/galleryVariants";
import { frameOuterSize, MOULDINGS, mouldingHeight } from "@/lib/moulding";
import { findRailFrame, type RailFrameMeta } from "@/lib/railFrames";
import type { RectShadow, WallRect } from "@/shaders/damaskWall";
import type { VirtualSpot } from "@/shaders/virtualLight";

type Vec3 = [number, number, number];

// 台座（目が動く作品だけ）。段階 2 の判定: 額縁の四辺から、額縁の幅の 3 割の余白
export const PANEL_DEPTH_CM = 5;
export const PANEL_PADDING_RATIO = 0.3;
// 額縁を台座から浮かせて掛ける距離（cm）。実物は掛け金具で浮いていて、影が下へずれる
export const FRAME_HANG_GAP_CM = 1.5;
// ダミーの額縁を壁から浮かせる距離（cm）
const DUMMY_HANG_GAP_CM = 0.8;
// ダミーの絵のスポットライトは、目が動く作品より少し弱い（目玉の作品を際立たせる）
const DUMMY_SPOT_RATIO = 0.85;

export type PlacedHanging = {
  hanging: Hanging;
  wall: Wall;
  yaw: number;
  // 額縁の裏の中心（部屋の座標）
  frameBack: Vec3;
  // 額縁の外形と、裏から最も手前までの厚み
  frameOuter: { width: number; height: number };
  frameDepth: number;
  // 台座（目が動く作品だけ）: 中心（部屋の座標、台座の前面）と大きさ
  panel: { width: number; height: number } | null;
  // 照らすスポットライト（部屋の座標）
  spot: VirtualSpot;
  spill: VirtualSpot;
  // 光が縁をかすめて壁に落とす影の向き（壁の上の cm / 手前へ 1cm あたり）
  lean: { x: number; y: number };
  // 壁の座標（壁の中心を原点とした右・上、cm）での中心
  wallCenter: [number, number];
  // 彫刻の額縁（目が動く作品の枠）
  rail: RailFrameMeta | null;
};

export type MonaLisaFrame = {
  outerCm: { width: number; height: number };
  backZ: number;
  frontZ: number;
};

export function placeHangings(
  variant: GalleryVariant,
  monaLisa: MonaLisaFrame,
  // 隣の展示室など、別の壁に掛ける絵（既定は展示室の絵）。spotScale で光を弱める
  options: {
    hangings?: Hanging[];
    walls?: Wall[];
    spotScale?: number;
  } = {},
): PlacedHanging[] {
  const { hangings = HANGINGS, walls = WALLS, spotScale = 1 } = options;
  return hangings.map((hanging) => {
    const { wall, yaw, position } = hangingPlacement(
      hanging,
      walls.find((w) => w.id === hanging.wall) ?? findWall(hanging.wall),
    );
    const isMonaLisa = hanging.id === "mona-lisa";
    const style = hanging.frame ? MOULDINGS[hanging.frame] : null;
    // 目が動く作品の枠は、3 枚で共通の彫刻の額縁（Green Man のスキャン）。モナリザは Scene から受け取る
    const rail = isMonaLisa
      ? monaLisa
      : hanging.kind === "stop"
        ? findRailFrame(hanging.id)
        : null;
    const frameOuter = rail
      ? rail.outerCm
      : frameOuterSize(hanging.sizeCm, style ?? MOULDINGS.gilt);
    const frameDepth = rail
      ? rail.frontZ - rail.backZ
      : mouldingHeight(style ?? MOULDINGS.gilt);
    const stop = hanging.kind === "stop";
    // 額縁の裏の壁からの距離。モナリザは段階 4 までの座標（絵の面 z = 0）に合わせる
    const backOut = isMonaLisa
      ? monaLisa.backZ - BACK_WALL_Z
      : stop
        ? PANEL_DEPTH_CM + FRAME_HANG_GAP_CM
        : DUMMY_HANG_GAP_CM;
    const frameBack = wallToWorld(wall, position, [0, 0, backOut]);
    const padding = frameOuter.width * PANEL_PADDING_RATIO;
    const panel = stop
      ? {
          width: frameOuter.width + padding * 2,
          height: frameOuter.height + padding * 2,
        }
      : null;
    // 光が狙うのは額縁の面
    const frameFace = wallToWorld(wall, position, [0, 0, backOut + 2]);
    const geometry = hangingSpotGeometry(
      wall,
      frameFace,
      frameOuter,
      variant.spot.spread,
    );
    const centerIrradiance =
      variant.spot.intensity * (stop ? 1 : DUMMY_SPOT_RATIO) * spotScale;
    const intensity = centerIrradiance * geometry.distance ** 2;
    const spot: VirtualSpot = {
      position: geometry.position,
      target: geometry.target,
      angle: geometry.angle,
      penumbra: variant.spot.penumbra,
      intensity,
      color: variant.spot.color,
    };
    // 光のこぼれ: 同じ器具から、主役の外へ弱く広く漏れる光。額縁を囲む光輪として壁へ届く
    const spill: VirtualSpot = {
      ...spot,
      angle: Math.min(geometry.angle * 2.2, 1.3),
      penumbra: 1,
      intensity: intensity * variant.spot.spill,
    };
    return {
      hanging,
      wall,
      yaw,
      frameBack,
      frameOuter,
      frameDepth,
      panel,
      spot,
      spill,
      lean: geometry.lean,
      wallCenter: [hanging.along, position[1] - wall.center[1]],
      rail: isMonaLisa ? null : (rail as RailFrameMeta | null),
    };
  });
}

// 壁ごとの台座と光だまり（壁紙のシェーダーに渡す、壁の座標の値）
export function wallLighting(placed: PlacedHanging[], wallId: WallId) {
  const onWall = placed.filter((p) => p.wall.id === wallId);
  const panels: (WallRect & { shadow: RectShadow })[] = onWall
    .filter((p) => p.panel)
    .map((p) => {
      const panel = p.panel as { width: number; height: number };
      // 台座の下の縁と右の縁を通る光が、厚みの分だけ奥の壁に届く位置（段階 2 の式）
      return {
        center: p.wallCenter,
        width: panel.width,
        height: panel.height,
        shadow: {
          offsetX: p.lean.x * PANEL_DEPTH_CM * 0.6,
          offsetY: p.lean.y * PANEL_DEPTH_CM,
          softness: 2.2,
          strength: 0.6,
        },
      };
    });
  const pools = onWall.flatMap((p) => {
    const frame: WallRect = {
      center: p.wallCenter,
      width: p.frameOuter.width,
      height: p.frameOuter.height,
    };
    const depth = p.frameDepth + DUMMY_HANG_GAP_CM;
    // こぼれの光も同じ器具から来るので、額縁の影の向きは同じ（広い光なので、影は薄くぼける）
    const spill = {
      spot: p.spill,
      frame,
      shadow: p.panel
        ? { offsetX: 0, offsetY: 0, softness: 1, strength: 0 }
        : {
            offsetX: p.lean.x * depth,
            offsetY: p.lean.y * depth,
            softness: 2.5 + depth * 0.5,
            strength: 0.6,
          },
    };
    // 目が動く作品は、本物のスポットライト（影を落とす）で照らすので、こぼれの光だけを焼き込む
    if (p.panel) return [spill];
    return [
      {
        spot: p.spot,
        frame,
        shadow: {
          offsetX: p.lean.x * depth,
          offsetY: p.lean.y * depth,
          softness: 1.2 + depth * 0.25,
          strength: 0.92,
        },
      },
      spill,
    ];
  });
  return { panels, pools };
}

export { findWall, WALLS };
