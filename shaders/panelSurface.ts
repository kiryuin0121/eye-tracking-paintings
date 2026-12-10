import {
  abs,
  color,
  exp,
  float,
  length,
  max,
  normalLocal,
  positionLocal,
  uniform,
  vec2,
} from "three/tsl";
import { Vector2 } from "three/webgpu";
import { noise4 } from "./noiseTexture";

// 台座の表面: 凹凸の無い艶消しの塗装（ユーザーの希望）。
// 完全に均一な色と粗さは CG の基本形状に見えるので、見る距離では凹凸と認識されない強さの
// 大きなむら（塗りむら）と細かな粒（塗料の粒子）を入れる。
// 額縁の周りは、額縁が光をさえぎるので、少し暗くする（接している部分の暗がり）
export function panelSurfaceNodes(
  panel: { color: string; roughness: number },
  frameOuterCm: { width: number; height: number },
) {
  // 台座の中心（= 額縁の中心）を原点とした位置（cm）
  const p = positionLocal;

  // ノイズは前もって計算したテクスチャから読む（shaders/noiseTexture.ts）
  const mottle = noise4(p.xy.mul(0.04).add(vec2(5.3, 1.1))).z.mul(0.035);
  const grain = noise4(p.xy.mul(1.6).add(vec2(2.1, 9.4))).x.mul(0.012);

  // 額縁の外寸は uniform で渡す（作品ごとに別のシェーダーにしない。段階 8）
  const frameHalf = uniform(
    new Vector2(frameOuterCm.width / 2, frameOuterCm.height / 2),
  );
  const outside = max(abs(p.xy).sub(frameHalf), vec2(0, 0));
  const frameDistance = length(outside);
  const contact = float(1).sub(exp(frameDistance.div(-3.5)).mul(0.3));

  // 台座の側面（厚み）は、正面より光が回らず暗い。斜めから見たとき、壁から出た板だと読める
  const side = float(1).sub(max(normalLocal.z, 0));
  const colorNode = color(panel.color)
    .mul(float(1).add(mottle).add(grain))
    .mul(contact)
    .mul(float(1).sub(side.mul(0.45)));
  const roughnessNode = float(panel.roughness).add(mottle.mul(1.2));
  return { colorNode, roughnessNode };
}
