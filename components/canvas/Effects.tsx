"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { film } from "three/addons/tsl/display/FilmNode.js";
import { float, mix, pass, renderOutput, smoothstep, uv } from "three/tsl";
import { RenderPipeline, type WebGPURenderer } from "three/webgpu";

// 写真らしさの後処理。どれも「気づかれない強さ」に留める（強くすると加工した CG に見える）
// - ブルーム: しきい値を高くし、金の稜線やニスの最も明るい光だけをにじませる
// - 周辺減光: レンズの性質。画面の端をわずかに暗くする
// - 粒状ノイズ: 暗部の色の段差（バンディング）を消すディザも兼ねる。トーンマッピングの後にかける
// MSAA は、レンダラーのサンプル数をパスが引き継ぐので保たれる
export default function Effects({
  bloomStrength = 0.05,
  vignette = 0.08,
  grain = 0.05,
}: {
  bloomStrength?: number;
  vignette?: number;
  grain?: number;
}) {
  const gl = useThree((state) => state.gl) as unknown as WebGPURenderer;
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);

  const pipeline = useMemo(() => {
    const p = new RenderPipeline(gl);
    const scenePass = pass(scene, camera);
    const hdr = scenePass.getTextureNode("output");

    const glow = bloom(hdr, bloomStrength, 0.35, 0.9);
    const edge = uv().sub(0.5).length().mul(1.4);
    const vignetted = hdr
      .add(glow)
      .mul(mix(float(1), float(1 - vignette), smoothstep(0.35, 1.0, edge)));

    // トーンマッピングと色空間の変換を先に済ませ、表示用の色に粒を乗せる
    p.outputColorTransform = false;
    p.outputNode = film(renderOutput(vignetted), float(grain));
    return p;
  }, [gl, scene, camera, bloomStrength, vignette, grain]);

  useEffect(() => () => pipeline.dispose(), [pipeline]);
  // 優先度 1 で描画を引き受ける（R3F の通常の描画を置き換える）
  useFrame(() => pipeline.render(), 1);

  return null;
}
