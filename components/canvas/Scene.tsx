"use client";

import {
  Canvas,
  extend,
  type ThreeToJSXElements,
  useFrame,
  useThree,
} from "@react-three/fiber";
import { Suspense, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import ViewerInput from "@/components/ViewerInput";
import { findPainting } from "@/lib/paintings";
import { readParams } from "@/lib/params";
import { useDebugStore } from "@/stores/debug";
import DebugHud from "./DebugHud";
import Painting from "./Painting";

declare module "@react-three/fiber" {
  interface ThreeElements extends ThreeToJSXElements<typeof THREE> {}
}

// biome-ignore lint/suspicious/noExplicitAny: three/webgpu の名前空間は extend の型に合わないため
extend(THREE as any);

// 絵（実寸 cm）が画面に収まる距離へカメラを置く。margin は絵の周りの余白の倍率
// 段階 5 で、見ている人の頭の位置に合わせる視錐台（HeadCoupledCamera）に置き換える
function FitCamera({
  width,
  height,
  margin = 1.3,
}: {
  width: number;
  height: number;
  margin?: number;
}) {
  const camera = useThree((state) => state.camera) as THREE.PerspectiveCamera;
  const size = useThree((state) => state.size);

  useLayoutEffect(() => {
    const halfV = THREE.MathUtils.degToRad(camera.fov) / 2;
    const aspect = size.width / size.height;
    const halfH = Math.atan(Math.tan(halfV) * aspect);
    const distance = Math.max(
      (height * margin) / 2 / Math.tan(halfV),
      (width * margin) / 2 / Math.tan(halfH),
    );
    camera.position.set(0, 0, distance);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
  }, [camera, size, width, height, margin]);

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

export default function Scene() {
  const params = useMemo(() => readParams(), []);
  const painting = findPainting(params.painting);

  return (
    <>
      <Canvas
        // トーンマッピングを切り、指定した色をそのまま出す
        flat
        // 長さの単位は cm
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
        <color attach="background" args={["#0a0f1e"]} />
        <FitCamera
          width={painting.physicalSizeCm.width}
          height={painting.physicalSizeCm.height}
        />
        <Suspense fallback={null}>
          <Painting painting={painting} fixedLid={params.lid} />
        </Suspense>
        {params.debug && <DebugProbe />}
      </Canvas>
      <ViewerInput debug={params.debug} />
      {params.debug && <DebugHud />}
    </>
  );
}
