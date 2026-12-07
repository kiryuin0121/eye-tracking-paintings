"use client";

import { Canvas, extend, type ThreeToJSXElements } from "@react-three/fiber";
import * as THREE from "three/webgpu";
import StarryOrb from "./StarryOrb";

declare module "@react-three/fiber" {
  interface ThreeElements extends ThreeToJSXElements<typeof THREE> {}
}

// biome-ignore lint/suspicious/noExplicitAny: three/webgpu の名前空間は extend の型に合わないため
extend(THREE as any);

export default function Scene() {
  return (
    <Canvas
      // トーンマッピングを切り、指定した色をそのまま出す
      flat
      // WebGPU 非対応のブラウザでは WebGL2 に自動で切り替わる
      gl={async (props) => {
        // biome-ignore lint/suspicious/noExplicitAny: R3F の既定の引数と WebGPURenderer の引数の型が合わないため
        const renderer = new THREE.WebGPURenderer(props as any);
        await renderer.init();
        return renderer;
      }}
    >
      <color attach="background" args={["black"]} />
      <StarryOrb />
    </Canvas>
  );
}
