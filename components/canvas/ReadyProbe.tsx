"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import type * as THREE from "three/webgpu";
import { useExhibitStore } from "@/stores/exhibit";

// 描画の準備ができたかを知らせる。Suspense の中に置くので、素材の読み込みが終わってから動き出す。
// 1. シェーダーを先にまとめてコンパイルする（初めの数フレームの引っかかりを減らす）
// 2. その後、フレームの間隔が落ち着いた状態が続いたら「準備ができた」とする
//    （ニスの照り返しの環境が後から届いて材質を作り直す間の引っかかりも、ここで待つ）
const STABLE_FRAMES = 20;
const STABLE_DELTA_S = 0.1;
// 遅い端末（や、裏に回ったタブ）ではフレームの間隔が落ち着かないことがあるので、
// コンパイルの後この時間がたち、数フレーム描けていれば準備ができたとする
const FALLBACK_MS = 5000;
const FALLBACK_FRAMES = 3;
// 画面の外の物も含めて描く、準備のフレーム数（段階 5b）。
// compileAsync は画面に映る物しかコンパイルせず、後処理の描画先とも条件が違うので、
// 歩いて初めて画面に入った額縁や絵で、シェーダーのコンパイルの止まり（0.2 秒ほど）が起きていた。
// 読み込み画面の裏で、すべての物と影を実際の描画で一度描いておく
const WARMUP_FRAMES = 3;

export default function ReadyProbe() {
  const gl = useThree((state) => state.gl) as unknown as THREE.WebGPURenderer;
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);
  const ready = useExhibitStore((state) => state.ready);
  const setReady = useExhibitStore((state) => state.setReady);
  const compiledAt = useRef<number | null>(null);
  const framesSinceCompile = useRef(0);
  const stableFrames = useRef(0);
  const warmup = useRef<{ restore: (() => void) | null; frames: number }>({
    restore: null,
    frames: 0,
  });

  useEffect(() => {
    let cancelled = false;
    gl.compileAsync(scene, camera)
      .catch(() => {
        // コンパイルの前倒しに失敗しても、描画のときにコンパイルされるので続ける
      })
      .finally(() => {
        if (!cancelled) compiledAt.current = performance.now();
      });
    return () => {
      cancelled = true;
    };
  }, [gl, scene, camera]);

  useFrame((_, delta) => {
    if (ready || compiledAt.current === null) return;
    const w = warmup.current;
    if (w.frames < WARMUP_FRAMES) {
      if (w.frames === 0) {
        const culled: THREE.Object3D[] = [];
        scene.traverse((object) => {
          if (object.frustumCulled) {
            culled.push(object);
            object.frustumCulled = false;
          }
          const light = object as THREE.SpotLight;
          if (light.isSpotLight && light.castShadow)
            light.shadow.needsUpdate = true;
        });
        w.restore = () => {
          for (const object of culled) object.frustumCulled = true;
        };
      }
      w.frames += 1;
      if (w.frames === WARMUP_FRAMES) w.restore?.();
      return;
    }
    framesSinceCompile.current += 1;
    stableFrames.current =
      delta < STABLE_DELTA_S ? stableFrames.current + 1 : 0;
    const waited = performance.now() - compiledAt.current;
    if (
      stableFrames.current >= STABLE_FRAMES ||
      (waited > FALLBACK_MS && framesSinceCompile.current >= FALLBACK_FRAMES)
    ) {
      setReady();
      // 批評用の自動撮影が、描画の準備ができたかを確かめるための印
      document.documentElement.dataset.sceneReady = "1";
    }
  });

  return null;
}
