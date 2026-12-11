"use client";

import { OrbitControls, Stats } from "@react-three/drei";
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
import EntryModal from "@/components/EntryModal";
import ExhibitControls from "@/components/ExhibitControls";
import GazePlot from "@/components/GazePlot";

window.location.search.includes("trackbench");

import LoadingScreen from "@/components/LoadingScreen";
import ViewerInput from "@/components/ViewerInput";
import { DIAG_ON, diag } from "@/lib/diag";
import { FANCY_FRAME_02, fitFrame } from "@/lib/frameFit";
import { findGalleryVariant, galleryVariants } from "@/lib/galleryVariants";
import { findPainting } from "@/lib/paintings";
import { type CameraOrbit, type Params, readParams } from "@/lib/params";
import { PERF_ON } from "@/lib/perfProbe";
import { findRailFrame } from "@/lib/railFrames";
import { type MonaLisaFrame, placeHangings } from "@/lib/roomLayout";
import { tourRuntime } from "@/lib/tour/runtime";
import { stopSpotUniforms } from "@/lib/tour/stopLights";
import { tourStops } from "@/lib/tour/stops";
import { trackerStats } from "@/lib/tracking/faceTracker";
import { useDebugStore } from "@/stores/debug";
import { useViewerStore } from "@/stores/viewer";
import PerfHud from "../PerfHud";
import TourControls from "../TourControls";
import AdaptiveResolution from "./AdaptiveResolution";
import DebugHud from "./DebugHud";
import Effects from "./Effects";
import Frame from "./Frame";
import GalleryRoom, { CEILING_COLOR } from "./GalleryRoom";
import { DeferredEyePainting } from "./HungPicture";
import RailFrame from "./RailFrame";
import ReadyProbe from "./ReadyProbe";
import TourCamera from "./TourCamera";

declare module "@react-three/fiber" {
  interface ThreeElements extends ThreeToJSXElements<typeof THREE> {}
}

// biome-ignore lint/suspicious/noExplicitAny: three/webgpu の名前空間は extend の型に合わないため
extend(THREE as any);

// 鑑賞する作品の前の座標系: 絵の中心（部屋の座標）と、壁の向き（y 軸まわりの回転）
type ViewFrame = { center: [number, number, number]; yaw: number };

// 鑑賞する作品の前の座標（右・上・手前、cm）から部屋の座標へ
function fromViewFrame(frame: ViewFrame, x: number, y: number, z: number) {
  const c = Math.cos(frame.yaw);
  const s = Math.sin(frame.yaw);
  return new THREE.Vector3(
    frame.center[0] + x * c + z * s,
    frame.center[1] + y,
    frame.center[2] - x * s + z * c,
  );
}

// 批評用のカメラの初期位置。額縁（実寸 cm）が画面に収まる距離の正面に置く。
// ?cam=横の角度,縦の角度,距離 で、批評用の決まった構図に固定できる（角度は度、距離は cm）。
// ?eye=x,y,z&at=x,y,z では、部屋の座標にそのまま置く（部屋の全景や角を撮る）
function InitialCamera({
  width,
  height,
  margin = 1.3,
  orbit,
  frame,
  pose,
}: {
  width: number;
  height: number;
  margin?: number;
  orbit: CameraOrbit | null;
  frame: ViewFrame;
  pose: Params["pose"];
}) {
  const camera = useThree((state) => state.camera) as THREE.PerspectiveCamera;
  const size = useThree((state) => state.size);

  useLayoutEffect(() => {
    if (pose) {
      camera.position.set(...pose.eye);
      camera.lookAt(...pose.at);
      camera.updateProjectionMatrix();
      return;
    }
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
    camera.position.copy(
      fromViewFrame(
        frame,
        tx + distance * Math.cos(elevation) * Math.sin(azimuth),
        ty + distance * Math.sin(elevation),
        distance * Math.cos(elevation) * Math.cos(azimuth),
      ),
    );
    camera.lookAt(fromViewFrame(frame, tx, ty, 0));
    camera.updateProjectionMatrix();
  }, [camera, size, width, height, margin, orbit, frame, pose]);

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
  // 額縁の内側の縁（同じ物を渡し続ける。変わると絵の材質が作り直される）
  const frameLip = useMemo(
    () =>
      railFrame
        ? { sightCm: railFrame.sightCm, heightCm: railFrame.lipHeightCm }
        : null,
    [railFrame],
  );
  const fit = useMemo(
    () => fitFrame(FANCY_FRAME_02, painting.physicalSizeCm),
    [painting.physicalSizeCm],
  );
  const monaLisaFrame: MonaLisaFrame = useMemo(() => {
    const backZ = railFrame?.backZ ?? -FANCY_FRAME_02.canvas.z * fit.scale;
    return {
      outerCm: railFrame?.outerCm ?? fit.outerCm,
      backZ,
      frontZ: railFrame?.frontZ ?? backZ + 5,
    };
  }, [railFrame, fit]);
  const { variantId } = useControls("空間（段階 2）", {
    variantId: {
      label: "案",
      options: VARIANT_OPTIONS,
      value: findGalleryVariant(params.gallery).id,
    },
  });
  const variant = findGalleryVariant(variantId);

  // 止まって鑑賞する作品（一周する順）と、最初に立つ作品（?stop=）
  const placed = useMemo(
    () => placeHangings(variant, monaLisaFrame),
    [variant, monaLisaFrame],
  );
  const stops = useMemo(() => tourStops(placed), [placed]);
  // モナリザの絵と額縁の、材質の中で計算するスポットライト（本物の灯が照らしていない分）
  const monaLisaSpot = useMemo(() => {
    const mona = stops.find((s) => s.id === "mona-lisa");
    if (!mona) throw new Error("モナリザが展示室にありません");
    return stopSpotUniforms(mona.id, mona.spot);
  }, [stops]);
  const initialStop = Math.max(
    0,
    stops.findIndex((s) => s.id === params.stop),
  );
  const stop = useMemo(() => {
    const found = stops[initialStop];
    const outer = placed.find((p) => p.hanging.id === found.id)?.frameOuter;
    if (!outer) throw new Error(`${found.id} が展示室にありません`);
    return { ...found, outer };
  }, [stops, initialStop, placed]);
  const lookAt = useMemo(() => {
    if (params.pose) return params.pose.at;
    const [x, y] = params.cam?.lookAtCm ?? [0, 0];
    return fromViewFrame(stop.frame, x, y, 0).toArray() as [
      number,
      number,
      number,
    ];
  }, [params.pose, params.cam, stop.frame]);
  // 描画の細かさの上限（画面の画素の細かさを超えない）。歩いている間に遅ければ下げる（AdaptiveResolution）
  const maxDpr = Math.min(window.devicePixelRatio || 1, params.dpr ?? 1.25);
  // 批評用の撮影（?cam、?wide、?eye）以外は、立つ人の視点
  const standing = !params.pose && !params.cam && !params.wide;
  const limits = params.pose
    ? {
        ...REVIEW_LIMITS,
        minAzimuthAngle: -Infinity,
        maxAzimuthAngle: Infinity,
      }
    : REVIEW_LIMITS;

  return (
    <>
      <Canvas
        // 描画の細かさの上限は 1.25（2026-12-10）。1.5 だと、シェーダーを軽くしても寄った位置で 60fps に収まらなかった。
        // 寄れるのは絵から 1m までなので、細かさの差は目立たない（ユーザーの見立て）。?dpr= で比較用に変えられる。
        // 歩いている間に間に合わなければ、AdaptiveResolution が下げる
        dpr={maxDpr}
        // 長さの単位は cm
        shadows="percentage"
        onCreated={({ gl }) => {
          // 絵の色をなるべく変えずに、明るいところを自然に丸めるトーンマッピング
          gl.toneMapping = THREE.NeutralToneMapping;
        }}
        // 画角: 立つ人の視点は縦 55°（絵と台座と左右の壁紙まで見える。ユーザーが比較画像から選んだ）。
        // 批評用の接写は段階 2〜4 と同じ 35°
        camera={{
          fov: params.fov ?? (standing ? 55 : 35),
          near: 1,
          far: 5000,
          position: [0, 0, 300],
        }}
        // WebGPU 非対応のブラウザでは WebGL2 に自動で切り替わる。?webgl で WebGL2 を強制する
        gl={async (props) => {
          const renderer = new THREE.WebGPURenderer({
            // biome-ignore lint/suspicious/noExplicitAny: R3F の既定の引数と WebGPURenderer の引数の型が合わないため
            ...(props as any),
            forceWebGL: params.forceWebGL,
            trackTimestamp: PERF_ON,
          });
          await renderer.init();
          if (DIAG_ON) {
            // 調査用（?diag）: 描画の装置の喪失と、描画のエラーを記録に残す
            const onLost = renderer.onDeviceLost;
            renderer.onDeviceLost = (info) => {
              diag(`描画の装置を失った: ${info.message} ${info.reason ?? ""}`);
              onLost.call(renderer, info);
            };
            const onError = renderer.onError;
            renderer.onError = (info) => {
              diag(`描画のエラー: ${JSON.stringify(info).slice(0, 300)}`);
              onError.call(renderer, info);
            };
          }
          return renderer;
        }}
      >
        {PERF_ON && <PerfProbe />}
        {DIAG_ON && <DiagProbe />}
        {standing && <AdaptiveResolution maxDpr={maxDpr} />}
        {/* 背景色は天井と同じ紺（万一、面の隙間から見えても目立たない） */}
        <color attach="background" args={[CEILING_COLOR]} />
        {standing ? (
          <TourCamera
            stops={stops}
            initialStop={initialStop}
            distanceCm={params.dist}
            head={params.head}
            pinned={params.head != null || params.dist != null}
          />
        ) : (
          <InitialCamera
            orbit={params.cam}
            frame={stop.frame}
            pose={params.pose}
            width={stop.outer.width}
            height={stop.outer.height}
            margin={params.wide ? 2.2 : 1.25}
          />
        )}
        <Suspense fallback={null}>
          <GalleryRoom
            variant={variant}
            monaLisa={monaLisaFrame}
            activeStop={stop.id}
          />
          {railFrame ? (
            <RailFrame meta={railFrame} spot={monaLisaSpot} />
          ) : (
            <Frame fit={fit} showGoldMask={params.goldMask} />
          )}
          <DeferredEyePainting
            painting={painting}
            fixedLid={params.lid}
            fixedGaze={params.gaze}
            spot={monaLisaSpot}
            stopId="mona-lisa"
            frameLip={frameLip}
            eager={
              params.lid != null || params.gaze != null || frameLip === null
            }
          />
          <ReadyProbe />
        </Suspense>
        {/* 批評用の撮影では、絵を中心に回り込むカメラ */}
        {!standing && (
          <OrbitControls
            makeDefault
            target={lookAt}
            enablePan={false}
            enableDamping
            dampingFactor={0.06}
            rotateSpeed={0.45}
            zoomSpeed={0.7}
            {...limits}
            // 回り込める左右の範囲は、鑑賞する作品の壁の向きを中心にする
            minAzimuthAngle={
              limits.minAzimuthAngle + (params.pose ? 0 : stop.frame.yaw)
            }
            maxAzimuthAngle={
              limits.maxAzimuthAngle + (params.pose ? 0 : stop.frame.yaw)
            }
          />
        )}
        <Effects
          // ピントの深さは立つ人の視点だけ（批評用の接写では細部を見るので外す）
          focusTarget={standing ? "tour" : null}
          depthOfField={params.dof ?? 1}
        />
        {params.debug && <DebugProbe />}
        {/* fps の表示は確認用（?debug / ?perf）だけ。本番の画面には出さない */}
        {(params.debug || PERF_ON) && <Stats />}
      </Canvas>
      {/* 調整用の操作パネルは、確認用の表示（?debug）のときだけ出す */}
      <Leva hidden={!params.debug || params.clean} />
      <ViewerInput debug={params.debug} />
      {params.debug && <DebugHud />}
      {params.debug && <GazePlot />}
      {!params.clean && <LoadingScreen />}
      {!params.clean && <EntryModal />}
      <ExhibitControls hidden={params.clean} />
      {PERF_ON && <PerfHud />}
      {standing && (
        <TourControls hideArrows={params.clean} requireEntry={!params.clean} />
      )}
    </>
  );
}

// 調査用（?diag）: R3F の描画のループが回っているか（1 秒ごとに描画の回数を記録する）。
// requestAnimationFrame は回っているのに描画が止まっている、を見分ける
function DiagProbe() {
  const count = useRef({ frames: 0, since: 0 });
  useFrame(() => {
    const c = count.current;
    const now = performance.now();
    c.frames += 1;
    if (c.since === 0) c.since = now;
    if (now - c.since >= 1000) {
      diag(`描画のループ ${c.frames} 回/秒`);
      c.frames = 0;
      c.since = now;
    }
  });
  return null;
}

// GPU の 1 フレームの時間（ms）を window.__gpuMs に溜める（?perf のときだけ）
function PerfProbe() {
  const gl = useThree((state) => state.gl) as unknown as THREE.WebGPURenderer;
  const scene = useThree((state) => state.scene);
  // 材質を 1 つずつ差し替えて測るために、シーンと three を開く（?perf のときだけ）
  useLayoutEffect(() => {
    Object.assign(window, {
      __scene: scene,
      __THREE: THREE,
      __tour: tourRuntime,
      __gl: gl,
      __viewer: useViewerStore,
      __tracker: trackerStats,
    });
  }, [scene, gl]);
  const frame = useRef(0);
  useFrame(() => {
    frame.current += 1;
    if (frame.current % 10 !== 0) return;
    gl.resolveTimestampsAsync("render").then((ms) => {
      if (typeof ms !== "number") return;
      const w = window as unknown as { __gpuMs?: number[] };
      w.__gpuMs ??= [];
      w.__gpuMs.push(ms);
    });
  });
  // 撮影用: window.__capture = "request" にすると、描画した直後の画面を描画の画素のまま PNG で window.__capture に入れる
  // （ブラウザのスクリーンショットは CSS の大きさに縮むので、描画の細かさの比較に使えない）
  useFrame(() => {
    const w = window as unknown as { __capture?: string };
    if (w.__capture === "request")
      w.__capture = gl.domElement.toDataURL("image/png");
  }, 2);
  return null;
}
