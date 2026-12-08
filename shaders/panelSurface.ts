import {
  abs,
  color,
  exp,
  float,
  length,
  max,
  mx_fractal_noise_float,
  mx_noise_float,
  positionLocal,
  vec2,
  vec3,
} from "three/tsl";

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

  const mottle = mx_fractal_noise_float(vec3(p.xy.mul(0.04), 5.3)).mul(0.035);
  const grain = mx_noise_float(vec3(p.xy.mul(1.6), 2.1)).mul(0.012);

  const outside = max(
    abs(p.xy).sub(vec2(frameOuterCm.width / 2, frameOuterCm.height / 2)),
    vec2(0, 0),
  );
  const frameDistance = length(outside);
  const contact = float(1).sub(exp(frameDistance.div(-3.5)).mul(0.3));

  const colorNode = color(panel.color)
    .mul(float(1).add(mottle).add(grain))
    .mul(contact);
  const roughnessNode = float(panel.roughness).add(mottle.mul(1.2));
  return { colorNode, roughnessNode };
}
