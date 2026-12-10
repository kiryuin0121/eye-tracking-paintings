"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { dof } from "three/addons/tsl/display/DepthOfFieldNode.js";
import { film } from "three/addons/tsl/display/FilmNode.js";
import { smaa } from "three/addons/tsl/display/SMAANode.js";
import {
  bitAnd,
  Fn,
  float,
  floatBitsToUint,
  mix,
  pass,
  renderOutput,
  select,
  smoothstep,
  uint,
  uniform,
  uv,
  vec4,
} from "three/tsl";
import { RenderPipeline, Vector3, type WebGPURenderer } from "three/webgpu";
import { tourRuntime } from "@/lib/tour/runtime";
import { compileGate } from "./ReadyProbe";

// 写真らしさの後処理。どれも「気づかれない強さ」に留める（強くすると加工した CG に見える）
// - ブルーム: しきい値を高くし、金の稜線やニスの最も明るい光だけをにじませる
// - 周辺減光: レンズの性質。画面の端をわずかに暗くする
// - 粒状ノイズ: 暗部の色の段差（バンディング）を消すディザも兼ねる。トーンマッピングの後にかける
// - ピントの深さ: 鑑賞している絵に合焦し、手前と奥の物をぼかす（人が絵を見つめているときの見え方。
//   引きの画面で、注目していない物まで鮮明だと没入感が損なわれる）
// 縁のギザギザ: SMAA（下の説明）
export default function Effects({
  bloomStrength = 0.05,
  vignette = 0.08,
  grain = 0.05,
  focusTarget = null,
  depthOfField = 1,
}: {
  bloomStrength?: number;
  vignette?: number;
  grain?: number;
  // 合焦する点（部屋の座標、cm）。"tour" は見て回る視点が決める点（鑑賞中の絵の中心、歩いている間は見ている点）
  focusTarget?: [number, number, number] | "tour" | null;
  // ピントの深さの強さ（0 で無し、1 が標準）
  depthOfField?: number;
}) {
  const gl = useThree((state) => state.gl) as unknown as WebGPURenderer;
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);

  // 合焦する距離（カメラの向きに沿った距離、cm）。毎フレーム、絵までの距離に追従させる
  const focus = useMemo(() => uniform(200), []);

  const pipeline = useMemo(() => {
    const p = new RenderPipeline(gl);
    // 縁のギザギザは MSAA ではなく、最後に SMAA で消す（2026-12-10）。
    // 彫刻の額縁は細かい三角形の集まりで、MSAA 4× だと寄った位置で 1 フレームが 60fps に収まらなかった。
    // SMAA は額縁の縁を MSAA 4× に近いなめらかさにし、絵の質感（ひび・粒）は変えない（比較画像で確認）
    const scenePass = pass(scene, camera, { samples: 0 });
    const rawColor = scenePass.getTextureNode("output");
    // 数でない値（NaN）・無限大の画素は 0 にする。1 画素でも残ると、ブルームとピントの深さの処理が
    // 画面の広い範囲に広げ、黒い四角のちらつきになる（2026-12-09 のユーザーの指摘）。
    // 浅い角度で見た壁紙に、数フレームに 1 画素ほど出る（法線マップの接線の組み立てが退化する所と見ている）。
    // 守りの無い状態で 150 フレーム中 4 回、守りを入れて 0 回。?nan で該当の画素を赤紫に塗って探せる
    const bad = Fn(() => {
      const sum = rawColor.r.add(rawColor.g).add(rawColor.b).add(rawColor.a);
      // 型の定義では BitcastNode が uint のノードとして扱えない
      const bits = floatBitsToUint(sum) as unknown as ReturnType<typeof uint>;
      return bitAnd(bits, uint(0x7f800000)).equal(uint(0x7f800000));
    })();
    const DEBUG_NAN =
      typeof window !== "undefined" && window.location.search.includes("nan");
    const color = select(
      bad,
      DEBUG_NAN ? vec4(1, 0, 1, 1) : vec4(0, 0, 0, 1),
      rawColor,
    ) as unknown as typeof rawColor;
    // 合焦面から 2.5m 離れると最もぼける（作り直しの批評 round 1: 3.5m では壁沿いの奥のぼけが弱かった）。
    // ぼけの大きさは強さで変える
    const hdr =
      depthOfField > 0 && focusTarget
        ? (dof(
            color,
            scenePass.getViewZNode(),
            focus,
            float(250),
            // 標準（1）の強さは、ユーザーが比較画像の弱と強の中間を選んだもの
            float(11 * depthOfField),
            // 型の定義では vec4 のノードとして扱えないが、描画の結果の色（vec4）を返す
          ) as unknown as typeof color)
        : color;

    const glow = bloom(hdr, bloomStrength, 0.35, 0.9);
    const edge = uv().sub(0.5).length().mul(1.4);
    const vignetted = hdr
      .add(glow)
      .mul(mix(float(1), float(1 - vignette), smoothstep(0.35, 1.0, edge)));

    // トーンマッピングと色空間の変換を先に済ませ、表示用の色に粒を乗せる
    p.outputColorTransform = false;
    // 粒は縁の検出を乱すので、SMAA の後に乗せる
    const display = renderOutput(vignetted);
    p.outputNode = film(
      smaa(display) as unknown as typeof display,
      float(grain),
    );
    return p;
  }, [
    gl,
    scene,
    camera,
    bloomStrength,
    vignette,
    grain,
    depthOfField,
    focusTarget,
    focus,
  ]);

  useEffect(() => () => pipeline.dispose(), [pipeline]);
  // 優先度 1 で描画を引き受ける（R3F の通常の描画を置き換える）
  const toTarget = useMemo(() => new Vector3(), []);
  const forward = useMemo(() => new Vector3(), []);
  useFrame((_, delta) => {
    if (focusTarget) {
      camera.getWorldDirection(forward);
      if (focusTarget === "tour") toTarget.copy(tourRuntime.focus);
      else toTarget.set(...focusTarget);
      toTarget.sub(camera.position);
      const distance = Math.max(30, toTarget.dot(forward));
      // 目のピント合わせのように、少し遅れて追う
      const k = 1 - Math.exp(-8 * Math.min(delta, 0.1));
      focus.value += (distance - focus.value) * k;
    }
    // 前倒しのコンパイルの間は描かない（読み込み画面の下なので見えない。ReadyProbe）
    if (compileGate.compiling) return;
    pipeline.render();
  }, 1);

  return null;
}
