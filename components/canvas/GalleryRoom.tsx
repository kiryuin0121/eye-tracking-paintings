"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import {
  Color,
  DoubleSide,
  NoColorSpace,
  Object3D,
  PMREMGenerator,
  RepeatWrapping,
  Shape,
  ShapeGeometry,
  type SpotLight,
  SRGBColorSpace,
  type Texture,
  type WebGPURenderer,
} from "three/webgpu";
import { useDecodedTexture } from "@/lib/decodedTexture";
import { createGalleryEnvironmentScene } from "@/lib/galleryEnvironment";
import {
  CEILING_Y,
  DOORWAY,
  FLOOR_Y,
  FRIEZE_COLOR,
  type Hanging,
  PICTURE_RAIL_CM,
  ROOM,
  WALLS,
  type Wall,
  wallYaw,
} from "@/lib/galleryRoom";
import type { GalleryVariant } from "@/lib/galleryVariants";
import { buildProfileRun } from "@/lib/moulding";
import { type Painting as PaintingData, paintings } from "@/lib/paintings";
import {
  FRAME_HANG_GAP_CM,
  type MonaLisaFrame,
  PANEL_DEPTH_CM,
  type PlacedHanging,
  placeHangings,
  wallLighting,
} from "@/lib/roomLayout";
import { placeSconces, sconceWallPools } from "@/lib/sconces";
import { poolWeight, realLightState, tourRuntime } from "@/lib/tour/runtime";
import { setVirtualWeights, stopSpotUniforms } from "@/lib/tour/stopLights";
import {
  type DamaskWallLayout,
  type DamaskWallTextures,
  damaskWallNodes,
} from "@/shaders/damaskWall";
import {
  type OakLook,
  type OakTextures,
  oakFloorNodes,
} from "@/shaders/oakFloor";
import { panelSurfaceNodes } from "@/shaders/panelSurface";
import {
  litSurface,
  setSpotUniforms,
  spotDirection,
  spotIrradiance,
  spotUniforms,
} from "@/shaders/virtualLight";
import HungPicture from "./HungPicture";
import Sconces from "./Sconces";

// 壁紙の柄の 1 周期の実寸（cm）。tools/wallpaper/make_damask_tile.py の出力に合わせる
const DAMASK_PERIOD_CM = { x: 46, y: 59.9 };
// 紙の繊維の質感の 1 周期（cm）
const PAPER_PERIOD_CM = 22;
// 台座の角の丸み（cm）。完全に鋭い角は CG の基本形状に見えるので、縁に細い光が乗る程度に丸める
const PANEL_CORNER_RADIUS_CM = 0.4;
// 壁の厚み（入口の側面に見える）
const WALL_THICKNESS_CM = 25;
// 隣の展示室の始まり（手前の壁の裏の面）
const NEXT_ROOM_START_Z = WALLS[2].center[2] + WALL_THICKNESS_CM;
// 絵の色の平均の反射率（床の照り返しの明るさに使う）
const _PAINTING_MEAN_ALBEDO = 0.18;
// 入口の向こうの、隣の展示室（暗い。壁の照明だけ）
const NEXT_ROOM = { width: 700, depth: 500 };

// 巾木の断面 [手前への出, 高さ]（cm）。平らな板の上に、丸い面取りと段
// 下端は床より少し下から始める（床と同じ高さの面があると、重なってちらつき、明るい線に見える）
const BASEBOARD_PROFILE: [number, number][] = [
  [0, -0.5],
  [1.8, -0.5],
  [1.8, 13],
  [1.6, 14],
  [1.6, 15.2],
  [1.2, 16.2],
  [0.6, 17],
  [0, 17.4],
];
// 廻り縁の断面（床から 380cm）: 高さ 8cm・出 5cm。玉縁の上面がブラケットの上向きの光を細く拾う
const PICTURE_RAIL_PROFILE: [number, number][] = [
  [0, 0],
  [2.5, 0],
  [3.5, 1.2],
  [4.6, 2.8],
  [5, 4.2],
  [4.6, 5.6],
  [3.4, 6.6],
  [2.2, 7.2],
  [2.2, 8],
  [0, 8],
];
// 廻り縁より上は、柄の無い艶消しのフリーズ（壁紙と同じ光を受ける。壁の中心からの高さ）
const WALL_FRIEZE = {
  fromY: PICTURE_RAIL_CM + 8 - ROOM.height / 2,
  color: FRIEZE_COLOR,
};
// 入口の枠の断面 [手前への出, 幅]（cm）。開口の縁から外へ
const CASING_PROFILE: [number, number][] = [
  [0, 0],
  [2.6, 0],
  [2.8, 0.6],
  [2.4, 1.4],
  [2.4, 3.6],
  [1.9, 4.2],
  [2.1, 7.5],
  [2.6, 9.6],
  [2.2, 11.2],
  [1.6, 11.8],
  [0, 12],
];

// 展示室（段階 5a）。小さめの長方形の部屋で、4 面の壁に絵が掛かる（lib/galleryRoom.ts）。
// 長さの単位は cm、モナリザの絵の面の中心が原点。
// 本物の光源は、目が動く作品のスポットライト（影を落とす）と、部屋全体に回り込む光だけ。
// ダミーの絵の光、壁の光だまり、ウォールウォッシャーは、受ける材質の中で計算する（shaders/virtualLight.ts）
export default function GalleryRoom({
  variant,
  monaLisa,
  activeStop,
  floorLook = DEFAULT_FLOOR_LOOK,
}: {
  // 床の見た目（比較画像の撮影用に、URL の引数で変えられる）
  floorLook?: OakLook;
  variant: GalleryVariant;
  monaLisa: MonaLisaFrame;
  // 最初に鑑賞する作品の id。見て回る視点が無いとき（批評用の撮影）は、この作品を本物の灯で照らす
  activeStop: string;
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
  const [tile, wallNormal, paperNormal, paperRoughness] = useDecodedTexture(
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
  const wallTextures: DamaskWallTextures = useMemo(
    () => ({ tile, normal: wallNormal, paperNormal, paperRoughness }),
    [tile, wallNormal, paperNormal, paperRoughness],
  );

  const placed = useMemo(
    () => placeHangings(variant, monaLisa),
    [variant, monaLisa],
  );
  // 最初に鑑賞する作品の壁。立つ人の視点は部屋の角が画面に入らない範囲なので、
  // 止まっている間に見えるのはこの壁だけ。ほかの壁の絵の画像は展示室が出てから読む（段階 8）
  const activeWall = placed.find((p) => p.hanging.id === activeStop)?.wall.id;
  // 壁付けのブラケット: 絵の掛け方から、空いた隙間に置く
  const sconces = useMemo(() => placeSconces(placed), [placed]);

  // ウォールウォッシャー: 天井際の、壁から 150cm の所に並んだ光。壁の上ほど明るいが、器具の反射板で上下の差は 4 倍以内に抑えられている
  const wash = useMemo(
    () => ({
      topY: ROOM.height / 2 - 10,
      distance: 150,
      eyeY: -EYE_FROM_WALL_CENTER,
      irradiance: variant.wallWash,
      falloff: 0.2,
      spacing: 120,
      color: variant.spot.color,
    }),
    [variant.wallWash, variant.spot.color],
  );

  // 焼き込みの光の値（uniform）。描画のたびに作り直すと材質も作り直されるので、ここでまとめて作る
  const spots = useMemo(
    () => placed.map((p) => spotUniforms(p.spot)),
    [placed],
  );
  const wallLayouts: DamaskWallLayout[] = useMemo(
    () =>
      WALLS.map((wall) => ({
        bounds: { width: wall.length, height: wall.height },
        periodCm: DAMASK_PERIOD_CM,
        paperPeriodCm: PAPER_PERIOD_CM,
        frieze: WALL_FRIEZE,
        ...toUniformLighting({
          ...wallLighting(placed, wall.id),
          pools: [
            ...wallLighting(placed, wall.id).pools,
            ...sconceWallPools(sconces, wall.id),
          ],
        }),
        wash,
      })),
    [placed, wash, sconces],
  );

  return (
    <>
      {/* 部屋全体にわずかに回り込む光（間接光の代わり）。影の中にも紺が残るよう、空側はわずかに青い灰色 */}
      <hemisphereLight args={["#7f8799", "#1d1a16", variant.ambient]} />

      <Sconces sconces={sconces} />
      {WALLS.map((wall, i) => (
        <RoomWall
          key={wall.id}
          wall={wall}
          textures={wallTextures}
          variant={variant}
          layout={wallLayouts[i]}
          doorway={wall.id === "front"}
        />
      ))}

      {placed.map((p, i) =>
        p.hanging.kind === "stop" ? (
          <StopBay
            key={p.hanging.id}
            placed={p}
            variant={variant}
            monaLisa={p.hanging.id === "mona-lisa"}
            deferImage={p.wall.id !== activeWall}
          />
        ) : (
          <WallMounted key={p.hanging.id} placed={p}>
            <HungPicture
              hanging={p.hanging}
              spot={spots[i]}
              deferImage={p.wall.id !== activeWall}
            />
          </WallMounted>
        ),
      )}

      <TourSpotLight
        stops={placed.filter((p) => p.hanging.kind === "stop")}
        fallbackStop={activeStop}
      />
      <Floor placed={placed} look={floorLook} fallbackStop={activeStop} />
      <Ceiling />
      <Trim />
      <NextRoom
        textures={wallTextures}
        variant={variant}
        wash={wash}
        monaLisa={monaLisa}
        floorLook={floorLook}
      />
    </>
  );
}

// 目の高さの、壁の中心からの位置（壁の中心は床から天井の中間）
const EYE_FROM_WALL_CENTER = ROOM.height / 2 + FLOOR_Y;

function toUniformLighting(lighting: ReturnType<typeof wallLighting>) {
  return {
    panels: lighting.panels,
    pools: lighting.pools.map((pool) => ({
      ...pool,
      spot: spotUniforms(pool.spot),
    })),
  };
}

// 壁の座標系（右・上・手前）に置く。額縁の裏の中心が原点
function WallMounted({
  placed,
  children,
}: {
  placed: PlacedHanging;
  children: React.ReactNode;
}) {
  return (
    <group position={placed.frameBack} rotation={[0, placed.yaw, 0]}>
      {children}
    </group>
  );
}

// 壁（ダマスク柄の壁紙）。入口のある手前の壁は、開口を切り抜いた形
function RoomWall({
  wall,
  textures,
  layout,
  variant,
  doorway = false,
}: {
  // 入口の開口を抜くか（展示室の入口の壁だけ。隣の部屋の奥の壁は抜かない）
  doorway?: boolean;
  wall: Wall;
  textures: DamaskWallTextures;
  layout: DamaskWallLayout;
  variant: GalleryVariant;
}) {
  const nodes = useMemo(
    () => damaskWallNodes(textures, layout, variant.wall),
    [textures, layout, variant.wall],
  );
  const geometry = useMemo(() => {
    const halfW = wall.length / 2;
    const halfH = wall.height / 2;
    const shape = new Shape();
    shape.moveTo(-halfW, -halfH);
    if (doorway) {
      const doorTop = -halfH + DOORWAY.height;
      shape.lineTo(-DOORWAY.width / 2, -halfH);
      shape.lineTo(-DOORWAY.width / 2, doorTop);
      shape.lineTo(DOORWAY.width / 2, doorTop);
      shape.lineTo(DOORWAY.width / 2, -halfH);
    }
    shape.lineTo(halfW, -halfH);
    shape.lineTo(halfW, halfH);
    shape.lineTo(-halfW, halfH);
    shape.lineTo(-halfW, -halfH);
    return new ShapeGeometry(shape);
  }, [wall, doorway]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  return (
    <mesh
      geometry={geometry}
      position={wall.center}
      rotation={[0, wallYaw(wall), 0]}
      receiveShadow
    >
      <meshStandardNodeMaterial
        colorNode={nodes.colorNode}
        roughnessNode={nodes.roughnessNode}
        normalNode={nodes.normalNode}
        emissiveNode={nodes.emissiveNode}
      />
    </mesh>
  );
}

// 目元の層がある作品（モナリザ以外。モナリザは Scene が置く）
function eyePaintingFor(id: string): PaintingData | null {
  if (id === "mona-lisa") return null;
  return paintings.find((p) => p.id === id && p.eyeLayers) ?? null;
}

// 目が動く作品の場所: 台座と、掛けた絵（モナリザの額縁と絵は Scene が置く）。
// 照らす光は、本物のスポットライト（TourSpotLight、作品の間を移る 1 灯）と、材質の中で計算する同じ光の和
function StopBay({
  placed,
  variant,
  monaLisa,
  deferImage,
}: {
  placed: PlacedHanging;
  variant: GalleryVariant;
  monaLisa: boolean;
  deferImage: boolean;
}) {
  const panel = placed.panel as { width: number; height: number };
  const geometry = useMemo(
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
  useEffect(() => () => geometry.dispose(), [geometry]);

  // 材質の中で計算する、この作品のスポットライト（本物の灯が照らしている分だけ弱まる。lib/tour/stopLights.ts）
  const virtualSpot = useMemo(
    () => stopSpotUniforms(placed.hanging.id, placed.spot),
    [placed.hanging.id, placed.spot],
  );
  // 台座の表面: 凹凸の無い艶消しの塗装。光のこぼれ（焼き込み）と、材質の中のスポットライトを受ける
  const surface = useMemo(() => {
    const nodes = panelSurfaceNodes(variant.panel, placed.frameOuter);
    const lit = (spot: ReturnType<typeof spotUniforms>) =>
      litSurface({
        irradiance: spotIrradiance(spot),
        lightDir: spotDirection(spot),
        albedo: nodes.colorNode,
        roughness: nodes.roughnessNode,
      });
    return {
      ...nodes,
      emissiveNode: lit(spotUniforms(placed.spill)).add(lit(virtualSpot)),
    };
  }, [variant.panel, placed, virtualSpot]);

  return (
    <WallMounted placed={placed}>
      {/* 台座（凹凸の無い艶消しの板）。額縁の裏から、掛ける隙間と台座の厚みの分だけ奥 */}
      <mesh
        geometry={geometry}
        position={[0, 0, -FRAME_HANG_GAP_CM - PANEL_DEPTH_CM / 2]}
        receiveShadow
      >
        <meshStandardNodeMaterial
          colorNode={surface.colorNode}
          roughnessNode={surface.roughnessNode}
          emissiveNode={surface.emissiveNode}
        />
      </mesh>
      {!monaLisa && (
        <HungPicture
          hanging={placed.hanging}
          spot={virtualSpot}
          rail={placed.rail}
          castShadow
          deferImage={deferImage}
          eyePainting={eyePaintingFor(placed.hanging.id)}
        />
      )}
    </WallMounted>
  );
}

// 本物のスポットライト（影を落とす 1 灯）。見て回る位置に合わせて、作品の間を移る（段階 5b）。
// 灯を足したり消したりすると、すべての材質のシェーダーが作り直されて止まるので、1 灯の位置と強さだけを変える。
// 歩き出すと前の作品で弱まり、道のりの後半で次の作品で強まる。弱めた分は材質の中の光が補う
function TourSpotLight({
  stops,
  fallbackStop,
}: {
  stops: PlacedHanging[];
  // 見て回る視点が無いとき（批評用の撮影）に照らす作品
  fallbackStop: string;
}) {
  const light = useRef<SpotLight>(null);
  const target = useMemo(() => new Object3D(), []);
  const placedOn = useRef<string | null>(null);
  const color = useMemo(() => new Color(), []);

  useFrame(() => {
    const spot = light.current;
    if (!spot) return;
    const real = tourRuntime.stopIds.length
      ? (() => {
          const state = realLightState();
          return { id: tourRuntime.stopIds[state.stop], weight: state.weight };
        })()
      : { id: fallbackStop, weight: 1 };
    const placed = stops.find((p) => p.hanging.id === real.id) ?? stops[0];
    if (placedOn.current !== placed.hanging.id) {
      placedOn.current = placed.hanging.id;
      spot.position.set(...placed.spot.position);
      target.position.set(...placed.spot.target);
      target.updateMatrixWorld();
      spot.angle = placed.spot.angle;
      spot.penumbra = placed.spot.penumbra;
      color.set(placed.spot.color);
      spot.color.copy(color);
      // 部屋の物は動かないので、影は灯が移ったときだけ描き直す
      spot.shadow.needsUpdate = true;
    }
    spot.intensity = placed.spot.intensity * real.weight;
    setVirtualWeights({ id: placed.hanging.id, weight: real.weight });
  });

  return (
    <>
      <primitive object={target} />
      <spotLight
        ref={light}
        target={target}
        decay={2}
        castShadow
        shadow-autoUpdate={false}
        shadow-mapSize={[2048, 2048]}
        // normalBias は額縁と台座の隙間より十分小さくする（大きいと影が物から離れて浮いて見える）
        shadow-bias={-0.00015}
        shadow-normalBias={0.05}
        shadow-radius={5}
        shadow-camera-near={80}
        shadow-camera-far={900}
      />
    </>
  );
}

// 床の板の素材。部屋と隣の部屋で共有する
function useFloorTextures(): OakTextures {
  const [color, wood, normal] = useDecodedTexture(
    [
      "/textures/floor/color.webp",
      "/textures/floor/wood.webp",
      "/textures/floor/normal.webp",
    ],
    (textures) => {
      (textures as Texture[]).forEach((texture, i) => {
        texture.wrapS = RepeatWrapping;
        texture.wrapT = RepeatWrapping;
        texture.colorSpace = i === 0 ? SRGBColorSpace : NoColorSpace;
        texture.anisotropy = 8;
      });
    },
  );
  return useMemo(() => ({ color, wood, normal }), [color, wood, normal]);
}

// 床の見た目の既定（比較画像でユーザーが決める: 明るさ・彩度・艶）
// 明るさの倍率と、奥の壁を正面から撮った画面の床の L*（tools/review/measure_floor.py）:
// 1 → 22、0.6 → 15（トーンマッピングで比例しない。おおよそ L* ≈ 22 × 倍率^0.75）
export const DEFAULT_FLOOR_LOOK: OakLook = {
  level: 0.39,
  saturation: 0.45,
  gloss: 0.6,
};

function Floor({
  placed,
  look,
  fallbackStop,
}: {
  placed: PlacedHanging[];
  look: OakLook;
  fallbackStop: string;
}) {
  const textures = useFloorTextures();
  // 映り込みは、鑑賞中の作品の壁の灯だけ（立つ人は壁を向いていて、頭を回せる範囲では横や背後の壁は床に映らない）。
  // 全部の灯を映り込みの数本ずつで計算すると、床が画面を占めたときに 1 フレーム 27ms かかった。
  // 壁を入れ替えるときにシェーダーを作り直さないよう、灯の数（壁ごとの最大数）の枠を作り、値だけを入れ替える
  const poolSlots = useMemo(() => {
    const counts = WALLS.map(
      (wall) => placed.filter((p) => p.wall.id === wall.id).length,
    );
    return Array.from({ length: Math.max(...counts) }, () =>
      spotUniforms({ ...placed[0].spot, intensity: 0 }),
    );
  }, [placed]);
  const nodes = useMemo(() => {
    const backZ = WALLS[0].center[2];
    return oakFloorNodes(textures, look, {
      spills: placed.map((p) => spotUniforms(p.spill)),
      pools: poolSlots,
      walls: {
        minX: -ROOM.width / 2,
        maxX: ROOM.width / 2,
        minZ: backZ,
        maxZ: backZ + ROOM.depth,
      },
    });
  }, [textures, placed, look, poolSlots]);
  // 見て回る位置に合わせて、映り込ませる壁を選ぶ（作品と作品の中ほどで、弱めてから入れ替える）
  useFrame(() => {
    const id = tourRuntime.stopIds.length
      ? tourRuntime.stopIds[realLightState().stop]
      : fallbackStop;
    const weight = tourRuntime.stopIds.length ? poolWeight() : 1;
    const wall = placed.find((p) => p.hanging.id === id)?.wall.id;
    const onWall = placed.filter((p) => p.wall.id === wall);
    poolSlots.forEach((slot, i) => {
      const spot = onWall[i]?.spot ?? placed[0].spot;
      setSpotUniforms(slot, spot, onWall[i] ? weight : 0);
    });
  });

  return (
    <mesh
      rotation={[-Math.PI / 2, 0, 0]}
      position={[0, FLOOR_Y, WALLS[1].center[2]]}
    >
      <planeGeometry args={[ROOM.width, ROOM.depth]} />
      <FloorMaterial nodes={nodes} />
    </mesh>
  );
}

function FloorMaterial({ nodes }: { nodes: ReturnType<typeof oakFloorNodes> }) {
  return (
    <meshStandardNodeMaterial
      colorNode={nodes.colorNode}
      roughnessNode={nodes.roughnessNode}
      normalNode={nodes.normalNode}
      emissiveNode={nodes.emissiveNode}
    />
  );
}

// 天井: 光の当たらない、艶消しの暗い面
function Ceiling() {
  return (
    <mesh
      rotation={[Math.PI / 2, 0, 0]}
      position={[0, CEILING_Y, WALLS[1].center[2]]}
    >
      <planeGeometry args={[ROOM.width, ROOM.depth]} />
      <meshStandardMaterial
        color={CEILING_COLOR}
        emissive={CEILING_COLOR}
        emissiveIntensity={0.8}
        roughness={1}
      />
    </mesh>
  );
}

// 部屋の配色（参考画像 3 の展示室にならい、青と金でまとめる）
// - 巾木・入口の枠・入口の内側: 台座と同じ紺の半艶の塗装
// - 天井: 暗い紺の艶消し（黒にすると、部屋の上が抜けた穴に見える）
export const TRIM_COLOR = "#25335c";
const TRIM_EMISSIVE = "#05070f";
// 廻り縁は巾木よりわずかに明るく（暗い線ではなく付け材として読めるように）
const RAIL_COLOR = "#2a3a68";
export const CEILING_COLOR = "#141a28";

// 巾木と入口の枠（紺の塗装、半艶）
function Trim() {
  const parts = useMemo(() => {
    const items: {
      key: string;
      wall: Wall;
      length: number;
      // 壁の座標（右・上）での中心と、z 軸まわりの回転
      at: [number, number];
      rotationZ: number;
      profile: [number, number][];
      out: number;
      caps: boolean;
    }[] = [];
    const casingWidth = 12;
    for (const wall of WALLS) {
      const floor = -wall.height / 2;
      if (wall.id === "front") {
        const inner = DOORWAY.width / 2 + casingWidth;
        const length = wall.length / 2 - inner;
        for (const side of [-1, 1]) {
          items.push({
            key: `base-front-${side}`,
            wall,
            length,
            at: [side * (inner + length / 2), floor],
            rotationZ: 0,
            profile: BASEBOARD_PROFILE,
            out: 0,
            caps: false,
          });
        }
        // 入口の枠: 左右の縦枠と、上の横枠（横枠は縦枠の上に載り、少し厚い）
        for (const side of [-1, 1]) {
          items.push({
            key: `casing-${side}`,
            wall,
            length: DOORWAY.height,
            at: [(side * DOORWAY.width) / 2, floor + DOORWAY.height / 2],
            rotationZ: side < 0 ? Math.PI / 2 : -Math.PI / 2,
            profile: CASING_PROFILE,
            out: 0,
            caps: false,
          });
        }
        items.push({
          key: "casing-head",
          wall,
          length: DOORWAY.width + casingWidth * 2 + 1.2,
          at: [0, floor + DOORWAY.height],
          rotationZ: 0,
          profile: CASING_PROFILE.map(([d, h]) => [d * 1.12, h * 1.1]),
          out: 0,
          caps: true,
        });
      } else {
        items.push({
          key: `base-${wall.id}`,
          wall,
          length: wall.length,
          at: [0, floor],
          rotationZ: 0,
          profile: BASEBOARD_PROFILE,
          out: 0,
          caps: false,
        });
      }
    }
    // 廻り縁（どの壁も端から端まで）
    for (const wall of WALLS) {
      items.push({
        key: `rail-${wall.id}`,
        wall,
        length: wall.length,
        at: [0, -wall.height / 2 + PICTURE_RAIL_CM],
        rotationZ: 0,
        profile: PICTURE_RAIL_PROFILE,
        out: 0,
        caps: false,
      });
    }
    return items.map((item) => ({
      ...item,
      geometry: buildProfileRun(item.length, item.profile, item.caps),
    }));
  }, []);
  useEffect(
    () => () => {
      for (const part of parts) part.geometry.dispose();
    },
    [parts],
  );

  return (
    <>
      {parts.map((part) => (
        <group
          key={part.key}
          position={part.wall.center}
          rotation={[0, wallYaw(part.wall), 0]}
        >
          <mesh
            geometry={part.geometry}
            position={[part.at[0], part.at[1], part.out]}
            rotation={[0, 0, part.rotationZ]}
          >
            {/* 壁をなでる光の照り返しを受けて、黒に潰れない暗い塗装 */}
            <meshStandardMaterial
              color={part.key.startsWith("rail-") ? RAIL_COLOR : TRIM_COLOR}
              emissive={TRIM_EMISSIVE}
              roughness={0.34}
              side={DoubleSide}
            />
          </mesh>
        </group>
      ))}
      <DoorReveal />
    </>
  );
}

// 入口の開口の内側（壁の厚み）
function DoorReveal() {
  const wall = WALLS[2];
  const floor = -wall.height / 2;
  const half = DOORWAY.width / 2;
  return (
    <group position={wall.center} rotation={[0, wallYaw(wall), 0]}>
      {[-1, 1].map((side) => (
        <mesh
          key={side}
          position={[
            side * half,
            floor + DOORWAY.height / 2,
            -WALL_THICKNESS_CM / 2,
          ]}
          rotation={[0, (-side * Math.PI) / 2, 0]}
        >
          <planeGeometry args={[WALL_THICKNESS_CM, DOORWAY.height]} />
          <meshStandardMaterial color={TRIM_COLOR} roughness={0.5} />
        </mesh>
      ))}
      <mesh
        position={[0, floor + DOORWAY.height, -WALL_THICKNESS_CM / 2]}
        rotation={[Math.PI / 2, 0, 0]}
      >
        <planeGeometry args={[DOORWAY.width, WALL_THICKNESS_CM]} />
        <meshStandardMaterial color={TRIM_COLOR} roughness={0.5} />
      </mesh>
    </group>
  );
}

// 隣の展示室の壁（入口から見える 3 面）
const NEXT_ROOM_WALLS: Wall[] = (() => {
  const centerY = WALLS[2].center[1];
  const startZ = NEXT_ROOM_START_Z;
  const midZ = startZ + NEXT_ROOM.depth / 2;
  return [
    {
      id: "front",
      center: [0, centerY, startZ + NEXT_ROOM.depth],
      normal: [0, 0, -1],
      length: NEXT_ROOM.width,
      height: ROOM.height,
    },
    {
      id: "left",
      center: [NEXT_ROOM.width / 2, centerY, midZ],
      normal: [-1, 0, 0],
      length: NEXT_ROOM.depth,
      height: ROOM.height,
    },
    {
      id: "right",
      center: [-NEXT_ROOM.width / 2, centerY, midZ],
      normal: [1, 0, 0],
      length: NEXT_ROOM.depth,
      height: ROOM.height,
    },
  ];
})();

// 隣の展示室の奥の壁に掛かった絵（入口から遠くに見える）
const NEXT_ROOM_HANGINGS: Hanging[] = [
  {
    id: "view-of-delft",
    wall: "front",
    along: -40,
    centerHeight: 150,
    kind: "dummy",
    title: "デルフト眺望",
    artist: "フェルメール",
    sizeCm: { width: 117.5, height: 96.5 },
    image: "/paintings/gallery/view-of-delft.webp",
    frame: "ebony",
  },
  {
    id: "windmill-wijk",
    wall: "front",
    along: 210,
    centerHeight: 150,
    kind: "dummy",
    title: "ワイク・バイ・ドゥールステーデの風車",
    artist: "ロイスダール",
    sizeCm: { width: 101, height: 83 },
    image: "/paintings/gallery/windmill-wijk.webp",
    frame: "gilt",
  },
];

// 入口の向こうの隣の展示室。展示室より暗く、奥の壁の絵が遠くに見える（奥行きが読める）
function NextRoom({
  textures,
  variant,
  wash,
  monaLisa,
  floorLook,
}: {
  floorLook: OakLook;
  textures: DamaskWallTextures;
  variant: GalleryVariant;
  wash: DamaskWallLayout["wash"];
  monaLisa: MonaLisaFrame;
}) {
  const placed = useMemo(
    () =>
      placeHangings(variant, monaLisa, {
        hangings: NEXT_ROOM_HANGINGS,
        walls: NEXT_ROOM_WALLS,
        spotScale: 0.55,
      }),
    [variant, monaLisa],
  );
  const spots = useMemo(
    () => placed.map((p) => spotUniforms(p.spot)),
    [placed],
  );
  const layouts: DamaskWallLayout[] = useMemo(
    () =>
      NEXT_ROOM_WALLS.map((wall) => ({
        bounds: { width: wall.length, height: wall.height },
        periodCm: DAMASK_PERIOD_CM,
        paperPeriodCm: PAPER_PERIOD_CM,
        frieze: WALL_FRIEZE,
        ...toUniformLighting(wallLighting(placed, wall.id)),
        wash: { ...wash, irradiance: wash.irradiance * 0.4 },
      })),
    [placed, wash],
  );
  const floorTextures = useFloorTextures();
  const floorNodes = useMemo(
    () =>
      oakFloorNodes(floorTextures, floorLook, {
        darken: 0.6,
        spills: placed.map((p) => spotUniforms(p.spill)),
        walls: {
          minX: -NEXT_ROOM.width / 2,
          maxX: NEXT_ROOM.width / 2,
          minZ: NEXT_ROOM_START_Z,
          maxZ: NEXT_ROOM_START_Z + NEXT_ROOM.depth,
        },
      }),
    [floorTextures, floorLook, placed],
  );
  const midZ = NEXT_ROOM_START_Z + NEXT_ROOM.depth / 2;
  // 隣の部屋にも巾木（床と壁の境が一本の線で切れて、書き割りに見えないように）
  const nextBaseboards = useMemo(
    () =>
      Object.fromEntries(
        NEXT_ROOM_WALLS.map((wall) => [
          wall.id,
          buildProfileRun(wall.length, BASEBOARD_PROFILE),
        ]),
      ),
    [],
  );
  useEffect(
    () => () => {
      for (const geometry of Object.values(nextBaseboards)) geometry.dispose();
    },
    [nextBaseboards],
  );

  return (
    // 隣の部屋は、この部屋の物を描いた後に描く（入口の外は壁に隠れる所が多く、先に描くと隠れる画素まで重い壁紙の計算をする）
    <group renderOrder={1}>
      {NEXT_ROOM_WALLS.map((wall, i) => (
        <RoomWall
          key={`next-${wall.id}`}
          wall={wall}
          textures={textures}
          layout={layouts[i]}
          variant={variant}
        />
      ))}
      {NEXT_ROOM_WALLS.map((wall) => (
        <group
          key={`next-base-${wall.id}`}
          position={wall.center}
          rotation={[0, wallYaw(wall), 0]}
        >
          <mesh
            geometry={nextBaseboards[wall.id]}
            position={[0, -wall.height / 2, 0]}
          >
            <meshStandardMaterial
              color={TRIM_COLOR}
              emissive={TRIM_EMISSIVE}
              roughness={0.34}
              side={DoubleSide}
            />
          </mesh>
        </group>
      ))}
      {placed.map((p, i) => (
        <WallMounted key={p.hanging.id} placed={p}>
          {/* 隣の部屋の絵は、展示室の入口からしか見えないので、展示室が出てから読む */}
          <HungPicture hanging={p.hanging} spot={spots[i]} deferImage />
        </WallMounted>
      ))}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, FLOOR_Y, midZ]}>
        <planeGeometry args={[NEXT_ROOM.width, NEXT_ROOM.depth]} />
        <FloorMaterial nodes={floorNodes} />
      </mesh>
      {/* 敷居: 入口の床の、壁の厚みの部分（石の板） */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[
          0,
          FLOOR_Y + 0.4,
          WALLS[2].center[2] + WALL_THICKNESS_CM / 2,
        ]}
      >
        <planeGeometry args={[DOORWAY.width, WALL_THICKNESS_CM]} />
        <meshStandardMaterial color="#3a3630" roughness={0.45} />
      </mesh>
      <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, CEILING_Y, midZ]}>
        <planeGeometry args={[NEXT_ROOM.width, NEXT_ROOM.depth]} />
        <meshStandardMaterial
          color={CEILING_COLOR}
          emissive={CEILING_COLOR}
          emissiveIntensity={0.8}
          roughness={1}
        />
      </mesh>
    </group>
  );
}
