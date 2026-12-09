"use client";

import { OrbitControls } from "@react-three/drei";
import {
  Canvas,
  extend,
  type ThreeToJSXElements,
  useFrame,
  useThree,
} from "@react-three/fiber";
import { Leva, useControls } from "leva";
import { Suspense, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import BgmPlayer from "@/components/BgmPlayer";
import Credits from "@/components/Credits";
import LoadingScreen from "@/components/LoadingScreen";
import ViewerInput from "@/components/ViewerInput";
import { FANCY_FRAME_02, fitFrame } from "@/lib/frameFit";
import { findGalleryVariant, galleryVariants } from "@/lib/galleryVariants";
import { findPainting } from "@/lib/paintings";
import { type CameraOrbit, readParams } from "@/lib/params";
import { findRailFrame } from "@/lib/railFrames";
import { useDebugStore } from "@/stores/debug";
import DebugHud from "./DebugHud";
import Effects from "./Effects";
import Frame from "./Frame";
import Gallery from "./Gallery";
import Painting from "./Painting";
import RailFrame from "./RailFrame";
import ReadyProbe from "./ReadyProbe";

declare module "@react-three/fiber" {
  interface ThreeElements extends ThreeToJSXElements<typeof THREE> {}
}

// biome-ignore lint/suspicious/noExplicitAny: three/webgpu の名前空間は extend の型に合わないため
extend(THREE as any);

// カメラの初期位置。既定では、額縁（実寸 cm）が画面に収まる距離の正面に置く。
// ?cam=横の角度,縦の角度,距離 で、批評用の決まった構図に固定できる（角度は度、距離は cm）。
// 段階 5 で、見ている人の頭の位置に合わせる視錐台（HeadCoupledCamera）と組み合わせる
function InitialCamera({
  width,
  height,
  margin = 1.3,
  orbit,
}: {
  width: number;
  height: number;
  margin?: number;
  orbit: CameraOrbit | null;
}) {
  const camera = useThree((state) => state.camera) as THREE.PerspectiveCamera;
  const size = useThree((state) => state.size);

  useLayoutEffect(() => {
    const halfV = THREE.MathUtils.degToRad(camera.fov) / 2;
    const aspect = size.width / size.height;
    const halfH = Math.atan(Math.tan(halfV) * aspect);
    const fitDistance = Math.max(
      (height * margin) / 2 / Math.tan(halfV),
      (width * margin) / 2 / Math.tan(halfH),
    );
    const azimuth = THREE.MathUtils.degToRad(orbit?.azimuthDeg ?? 0);
    const elevation = THREE.MathUtils.degToRad(orbit?.elevationDeg ?? 0);
    const distance = orbit?.distanceCm ?? fitDistance;
    const [tx, ty] = orbit?.lookAtCm ?? [0, 0];
    camera.position.set(
      tx + distance * Math.cos(elevation) * Math.sin(azimuth),
      ty + distance * Math.sin(elevation),
      distance * Math.cos(elevation) * Math.cos(azimuth),
    );
    camera.lookAt(tx, ty, 0);
    camera.updateProjectionMatrix();
  }, [camera, size, width, height, margin, orbit]);

  return null;
}

// 確認用の表示（?debug）に、描画の方式、fps、テクスチャの数を送る
function DebugProbe() {
  const gl = useThree((state) => state.gl) as unknown as THREE.WebGPURenderer;
  const setDebug = useDebugStore((state) => state.set);
  const frames = useRef(0);
  const elapsed = useRef(0);

  useFrame((_, delta) => {
    frames.current += 1;
    elapsed.current += delta;
    if (elapsed.current < 0.5) return;
    const backend = gl.backend as { isWebGPUBackend?: boolean };
    setDebug({
      backend: backend.isWebGPUBackend ? "WebGPU" : "WebGL2",
      fps: Math.round(frames.current / elapsed.current),
      textures: gl.info.memory.textures,
    });
    frames.current = 0;
    elapsed.current = 0;
  });

  return null;
}

const deg = THREE.MathUtils.degToRad;

// 絵を鑑賞する人の視点で動ける範囲（cm と度）。
// - 距離: 身を乗り出して寄る（70cm）〜 数歩下がって全体を眺める（520cm。縦長のスマホで額縁全体が収まる距離を含む）。
//   これより寄ると、スキャンした彫刻の解像度の限界（丸い葉先、粘土のような柔らかさ）が見える
// - 左右: 絵の前で少し横へ移る程度（±25 度）
// - 上下: 直立した目の高さから、かがむ・背伸びする程度（±18 度）
const VIEWER_LIMITS = {
  minDistance: 70,
  maxDistance: 520,
  minAzimuthAngle: -deg(25),
  maxAzimuthAngle: deg(25),
  minPolarAngle: deg(90 - 18),
  maxPolarAngle: deg(90 + 18),
};

// 批評用の撮影（?cam、?wide）では、額縁の角への接写や深い斜めも撮れるよう広げる
const REVIEW_LIMITS = {
  // 目元の拡大（段階 4 の批評）では 10cm 前後まで寄る
  minDistance: 8,
  maxDistance: 900,
  minAzimuthAngle: -Math.PI * 0.35,
  maxAzimuthAngle: Math.PI * 0.35,
  minPolarAngle: Math.PI * 0.2,
  maxPolarAngle: Math.PI * 0.75,
};

const VARIANT_OPTIONS = Object.fromEntries(
  galleryVariants.map((v) => [v.label, v.id]),
);

export default function Scene() {
  const params = useMemo(() => readParams(), []);
  const painting = findPainting(params.painting);
  // 額縁: 彫刻の 1 辺のスキャンから組み立てたものがあればそれを使い、無ければ Poly Haven の額縁を伸ばして使う
  const railFrame = findRailFrame(painting.id);
  const fit = useMemo(
    () => fitFrame(FANCY_FRAME_02, painting.physicalSizeCm),
    [painting.physicalSizeCm],
  );
  const frameOuter = railFrame?.outerCm ?? fit.outerCm;
  const frameBackZ = railFrame?.backZ ?? -FANCY_FRAME_02.canvas.z * fit.scale;
  const { variantId } = useControls("空間（段階 2）", {
    variantId: {
      label: "案",
      options: VARIANT_OPTIONS,
      value: findGalleryVariant(params.gallery).id,
    },
  });
  const variant = findGalleryVariant(variantId);

  return (
    <>
      <Canvas
        // 長さの単位は cm
        shadows="percentage"
        onCreated={({ gl }) => {
          // 絵の色をなるべく変えずに、明るいところを自然に丸めるトーンマッピング
          gl.toneMapping = THREE.NeutralToneMapping;
        }}
        camera={{ fov: 35, near: 1, far: 5000, position: [0, 0, 300] }}
        // WebGPU 非対応のブラウザでは WebGL2 に自動で切り替わる。?webgl で WebGL2 を強制する
        gl={async (props) => {
          const renderer = new THREE.WebGPURenderer({
            // biome-ignore lint/suspicious/noExplicitAny: R3F の既定の引数と WebGPURenderer の引数の型が合わないため
            ...(props as any),
            forceWebGL: params.forceWebGL,
          });
          await renderer.init();
          return renderer;
        }}
      >
        <color attach="background" args={["#05070d"]} />
        <InitialCamera
          orbit={params.cam}
          width={frameOuter.width}
          height={frameOuter.height}
          margin={params.wide ? 2.2 : 1.25}
        />
        <Suspense fallback={null}>
          <Gallery
            variant={variant}
            frameOuterCm={frameOuter}
            frameBackZ={frameBackZ}
          />
          {railFrame ? (
            <RailFrame meta={railFrame} />
          ) : (
            <Frame fit={fit} showGoldMask={params.goldMask} />
          )}
          <Painting
            painting={painting}
            fixedLid={params.lid}
            fixedGaze={params.gaze}
            frameLip={
              railFrame
                ? {
                    sightCm: railFrame.sightCm,
                    heightCm: railFrame.lipHeightCm,
                  }
                : null
            }
          />
          <ReadyProbe />
        </Suspense>
        {/* ズーム（ホイール・ピンチ）と、角度の回転（ドラッグ）。範囲は VIEWER_LIMITS（批評用の ?cam と ?wide では緩める） */}
        <OrbitControls
          makeDefault
          target={[
            params.cam?.lookAtCm?.[0] ?? 0,
            params.cam?.lookAtCm?.[1] ?? 0,
            0,
          ]}
          enablePan={false}
          enableDamping
          dampingFactor={0.06}
          rotateSpeed={0.45}
          zoomSpeed={0.7}
          {...(params.cam || params.wide ? REVIEW_LIMITS : VIEWER_LIMITS)}
        />
        <Effects />
        {params.debug && <DebugProbe />}
      </Canvas>
      {/* 調整用の操作パネルは、確認用の表示（?debug）のときだけ出す */}
      <Leva hidden={!params.debug || params.clean} />
      <ViewerInput debug={params.debug} hideButtons={params.clean} />
      {railFrame && !params.clean && <Credits />}
      {params.debug && <DebugHud />}
      {!params.clean && <LoadingScreen />}
      <BgmPlayer hideButton={params.clean} />
    </>
  );
}
