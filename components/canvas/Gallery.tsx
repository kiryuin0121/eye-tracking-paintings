"use client";

import { useTexture } from "@react-three/drei";
import { useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import {
  NoColorSpace,
  Object3D,
  PMREMGenerator,
  RepeatWrapping,
  type WebGPURenderer,
} from "three/webgpu";
import { createGalleryEnvironmentScene } from "@/lib/galleryEnvironment";
import type { GalleryVariant } from "@/lib/galleryVariants";
import { damaskWallNodes } from "@/shaders/damaskWall";
import { panelSurfaceNodes } from "@/shaders/panelSurface";

// 壁紙の柄の 1 周期の実寸（cm）。tools/wallpaper/make_damask_tile.py の出力に合わせる
const DAMASK_PERIOD_CM = { x: 46, y: 59.9 };
const WALL_SIZE_CM = { width: 1000, height: 700 };
// 紙の繊維の質感の 1 周期（cm）
const PAPER_PERIOD_CM = 22;
const PANEL_DEPTH_CM = 5;
const PANEL_PADDING_RATIO = 0.3;
// 台座の角の丸み（cm）。完全に鋭い角は CG の基本形状に見えるので、縁に細い光が乗る程度に丸める
const PANEL_CORNER_RADIUS_CM = 0.4;
// 額縁を台座から浮かせて掛ける距離（cm）。実物は掛け金具で浮いていて、影が下へずれる
const FRAME_HANG_GAP_CM = 1.5;
// 主役のスポットの位置: 額縁の上端から 120cm 上、絵から 130cm 手前、左へ 40cm（左右対称をくずす）
const SPOT_OFFSET_X_CM = -40;
const SPOT_HEIGHT_ABOVE_FRAME_CM = 120;
const SPOT_DISTANCE_CM = 130;

// 美術館の空間: 奥から、壁紙の壁 → 少し手前に出た台座の板 → （額縁と絵は Scene で置く）。
// 長さの単位は cm。絵の面が z = 0
export default function Gallery({
  variant,
  frameOuterCm,
  frameBackZ,
}: {
  variant: GalleryVariant;
  // 額縁の外形（cm）
  frameOuterCm: { width: number; height: number };
  // 額縁の背面の z（台座の前面をここに合わせる）
  frameBackZ: number;
}) {
  const gl = useThree((state) => state.gl) as unknown as WebGPURenderer;
  const scene = useThree((state) => state.scene);

  // 映り込み用の環境: 暗い展示室（lib/galleryEnvironment.ts）。額縁の金やニスの光沢に効く
  useEffect(() => {
    const pmrem = new PMREMGenerator(gl);
    const environment = pmrem.fromScene(
      createGalleryEnvironmentScene(),
      0.02,
    ).texture;
    scene.environment = environment;
    return () => {
      scene.environment = null;
      environment.dispose();
      pmrem.dispose();
    };
  }, [gl, scene]);

  useEffect(() => {
    scene.environmentIntensity = variant.environment;
  }, [scene, variant.environment]);

  // 壁紙の素材。どれもデータとして扱う（色空間の変換をしない）
  const [tile, wallNormal, paperNormal, paperRoughness] = useTexture(
    [
      "/textures/wallpaper/damask-tile.webp",
      "/textures/wallpaper/damask-normal.webp",
      "/textures/wallpaper/paper-normal.jpg",
      "/textures/wallpaper/paper-roughness.jpg",
    ],
    (textures) => {
      for (const texture of textures) {
        texture.wrapS = RepeatWrapping;
        texture.wrapT = RepeatWrapping;
        texture.colorSpace = NoColorSpace;
        texture.anisotropy = 8;
      }
    },
  );

  // 台座の大きさ: 額縁の四辺から同じ余白を取った長方形（段階 2 の判定）。
  // 余白は額縁の幅の 3 割（参考画像 3 の比率）
  const panel = useMemo(() => {
    const padding = frameOuterCm.width * PANEL_PADDING_RATIO;
    return {
      width: frameOuterCm.width + padding * 2,
      height: frameOuterCm.height + padding * 2,
      centerY: 0,
      frontZ: frameBackZ - FRAME_HANG_GAP_CM,
    };
  }, [frameOuterCm, frameBackZ]);

  // 台座が壁に落とす影のずれ: 主役のスポットから台座の縁を通る光が、厚みの分だけ奥の壁に届く位置。
  // 上下は台座の下の縁、左右は右の縁（光は左上から来るので、影は下と右に出る）で求める
  const panelShadow = useMemo(() => {
    const light = {
      x: SPOT_OFFSET_X_CM,
      y: frameOuterCm.height / 2 + SPOT_HEIGHT_ABOVE_FRAME_CM,
      z: SPOT_DISTANCE_CM,
    };
    const toWall = PANEL_DEPTH_CM / (light.z - panel.frontZ);
    const bottom = -panel.height / 2;
    const right = panel.width / 2;
    return {
      offsetX: (right - light.x) * toWall * 0.6,
      offsetY: (bottom - light.y) * toWall,
      softness: 2.2,
      strength: 0.6,
    };
  }, [frameOuterCm.height, panel]);

  const wall = useMemo(
    () =>
      damaskWallNodes(
        { tile, normal: wallNormal, paperNormal, paperRoughness },
        {
          sizeCm: WALL_SIZE_CM,
          periodCm: DAMASK_PERIOD_CM,
          paperPeriodCm: PAPER_PERIOD_CM,
          panel: { width: panel.width, height: panel.height },
          panelShadow,
        },
        variant.wall,
      ),
    [
      tile,
      wallNormal,
      paperNormal,
      paperRoughness,
      panel,
      panelShadow,
      variant.wall,
    ],
  );

  // 台座の表面: 凹凸の無い艶消しの塗装。ただし完全に均一だと CG に見えるので、
  // 見る距離では凹凸と認識されない強さの、色と粗さのむらを入れる。額縁の周りは光が回り込みにくく少し暗い
  const panelSurface = useMemo(
    () => panelSurfaceNodes(variant.panel, frameOuterCm),
    [variant.panel, frameOuterCm],
  );

  // スポットライトは天井から急な角度で当てる（美術館の照明）。
  // 額縁の下に影が落ち、台座に上から下への明暗ができる
  const target = useMemo(() => new Object3D(), []);
  const panelGeometry = useMemo(
    () =>
      new RoundedBoxGeometry(
        panel.width,
        panel.height,
        PANEL_DEPTH_CM,
        4,
        PANEL_CORNER_RADIUS_CM,
      ),
    [panel.width, panel.height],
  );
  useEffect(() => () => panelGeometry.dispose(), [panelGeometry]);

  // 光は距離の 2 乗で弱まる（decay 2）。長さの単位が cm なので、強さは「絵の中心での明るさ」
  // （variant の値）に距離の 2 乗を掛けて決める。光源に近い台座の上ほど明るく、下へ暗くなる
  const spot = useMemo(() => {
    const targetY = -frameOuterCm.height * 0.08;
    // 少し左に寄せて、左右対称をくずす（完全な対称は CG の典型。片側の縁だけが光り、厚みも読める）
    const position: [number, number, number] = [
      SPOT_OFFSET_X_CM,
      frameOuterCm.height / 2 + SPOT_HEIGHT_ABOVE_FRAME_CM,
      SPOT_DISTANCE_CM,
    ];
    const distance = Math.hypot(
      position[0],
      position[1] - targetY,
      position[2],
    );
    // 光の広がり: 額縁の半対角線 × spread の円を照らす。外側の縁は penumbra でぼかす
    const radius =
      (Math.hypot(frameOuterCm.width, frameOuterCm.height) / 2) *
      variant.spot.spread;
    return {
      position,
      targetY,
      angle: Math.atan(radius / distance),
      intensity: variant.spot.intensity * distance * distance,
    };
  }, [frameOuterCm, variant.spot.spread, variant.spot.intensity]);

  // ウォールウォッシャー: 天井際の壁の近くに 2 灯。浅い角度で壁をかすめ、天井際から下へ暗くなる勾配と、
  // 柄の艶を出す。強さは「壁の目の高さでの明るさ」（variant の値）に距離の 2 乗を掛けて決める
  const washers = useMemo(() => {
    const wallZ = panel.frontZ - PANEL_DEPTH_CM;
    return [-150, 150].map((x) => {
      const position: [number, number, number] = [
        x,
        frameOuterCm.height / 2 + 170,
        wallZ + 70,
      ];
      const target: [number, number, number] = [x, -40, wallZ];
      const distance = Math.hypot(
        position[1] - target[1],
        position[2] - target[2],
      );
      return {
        position,
        target,
        intensity: variant.wallWash * distance * distance,
      };
    });
  }, [frameOuterCm.height, panel.frontZ, variant.wallWash]);
  const washTargets = useMemo(() => [new Object3D(), new Object3D()], []);

  return (
    <>
      {/* 部屋全体にわずかに回り込む光（間接光の代わり）。影の中にも紺が残るよう、空側はわずかに青い灰色 */}
      <hemisphereLight args={["#7f8799", "#1d1a16", variant.ambient]} />
      <primitive object={target} position={[0, spot.targetY, 0]} />
      <spotLight
        position={spot.position}
        target={target}
        color={variant.spot.color}
        intensity={spot.intensity}
        angle={spot.angle}
        penumbra={variant.spot.penumbra}
        decay={2}
        castShadow
        shadow-mapSize={[2048, 2048]}
        // normalBias は額縁と台座の隙間より十分小さくする（大きいと影が物から離れて浮いて見える）
        shadow-bias={-0.00015}
        shadow-normalBias={0.05}
        shadow-radius={5}
        shadow-camera-near={50}
        shadow-camera-far={800}
      />
      {/* 光のこぼれ: 同じ器具から、主役の外へ弱く広く漏れる光。額縁を囲む光輪として台座の外の壁へ届く（影は落とさない） */}
      <spotLight
        position={spot.position}
        target={target}
        color={variant.spot.color}
        intensity={spot.intensity * variant.spot.spill}
        angle={Math.min(spot.angle * 2.2, 1.3)}
        penumbra={1}
        decay={2}
      />

      {/* ウォールウォッシャー（影は落とさない） */}
      {washers.map((washer, i) => (
        <group key={washer.position[0]}>
          <primitive object={washTargets[i]} position={washer.target} />
          <spotLight
            position={washer.position}
            target={washTargets[i]}
            color={variant.spot.color}
            intensity={washer.intensity}
            angle={0.75}
            penumbra={1}
            decay={2}
          />
        </group>
      ))}

      {/* 壁紙の壁 */}
      <mesh
        position={[0, panel.centerY, panel.frontZ - PANEL_DEPTH_CM]}
        receiveShadow
      >
        <planeGeometry args={[WALL_SIZE_CM.width, WALL_SIZE_CM.height]} />
        <meshStandardNodeMaterial
          colorNode={wall.colorNode}
          roughnessNode={wall.roughnessNode}
          normalNode={wall.normalNode}
        />
      </mesh>

      {/* 台座（凹凸の無い艶消しの板）。壁への影は壁紙のシェーダーで計算する（幅一定の硬い帯にしないため） */}
      <mesh
        geometry={panelGeometry}
        position={[0, panel.centerY, panel.frontZ - PANEL_DEPTH_CM / 2]}
        receiveShadow
      >
        <meshStandardNodeMaterial
          colorNode={panelSurface.colorNode}
          roughnessNode={panelSurface.roughnessNode}
        />
      </mesh>
    </>
  );
}
