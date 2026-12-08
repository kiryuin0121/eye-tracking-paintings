import type { Texture } from "three";
import {
  float,
  length,
  max,
  min,
  mix,
  mx_noise_float,
  smoothstep,
  texture,
  uv,
  vec3,
} from "three/tsl";

// 額縁の金。スキャンの色の画像から、場所ごとに素材を分ける。
// - 金箔: 彩度が高く黄色い所。金属として、金の色の映り込みを返す
// - 赤茶の下地（ボーラス）、クリーム色の地（ジェッソ）: 非金属のまま
// 金箔かどうかは、ぼかした色（ミップマップの粗い段）で決める。
// 細かい色の斑点からそのまま決めると、金属と非金属がまだらになり、ラメのようにちらつくため
export function gildedFrameNodes(maps: {
  color: Texture;
  roughness: Texture;
  normal: Texture;
  ao: Texture;
}) {
  const base = texture(maps.color, uv());
  const blurred = texture(maps.color, uv()).level(float(4));

  // しきい値はリニア空間の値（シェーダーの中の色はリニア）。スキャンの色を実測して決めた:
  // 黄土色の金は 彩度 0.62〜0.84・g/r 0.50〜0.70、赤茶の下地は g/r がより低く、クリーム色の地は g/r が高い
  const high = max(max(blurred.r, blurred.g), blurred.b);
  const low = min(min(blurred.r, blurred.g), blurred.b);
  const saturation = high.sub(low).div(high.max(0.001));
  const warmth = blurred.g.div(blurred.r.max(0.001));
  const blurredLuminance = blurred.r
    .mul(0.3)
    .add(blurred.g.mul(0.59))
    .add(blurred.b.mul(0.11));
  // クリーム色の地（絵の際の縁）は明るいので、明るさでも除く
  const gold = smoothstep(0.5, 0.65, saturation)
    .mul(smoothstep(0.4, 0.48, warmth))
    .mul(float(1).sub(smoothstep(0.74, 0.86, warmth)))
    .mul(float(1).sub(smoothstep(0.3, 0.42, blurredLuminance)));

  const luminance = base.r.mul(0.3).add(base.g.mul(0.59)).add(base.b.mul(0.11));
  const cream = smoothstep(0.74, 0.86, warmth).mul(
    smoothstep(0.2, 0.35, luminance),
  );

  // 溝の暗がり（Blender の Cycles で焼き込んだもの）
  const ao = texture(maps.ao, uv()).r;

  // 飾り（凹凸の強い所）かどうか。法線マップの傾きの大きさで見分ける
  const fineNormal = texture(maps.normal, uv()).xyz;
  const tangentNormal = fineNormal.mul(2).sub(1);
  const relief = smoothstep(0.08, 0.35, length(tangentNormal.xy));

  // 金属部分の色（金の反射色）。古い金箔は場所ごとに色が違う:
  // - 本物の金の反射色（リニア 1.0, 0.74, 0.36）に、スキャンの色合いの変化（ぼかした段）を半分ほど戻す
  // - 平らな面は飾りより一段暗く（全面が同じ明るさに光ると、新品のメッキやゲームの金に見える）
  // - 溝ほど暗く、橙から赤茶に寄せる（凹んだ金属は光が何度も反射してから出るので、色が濃くなる）
  // 砂粒の斑点は色に入れない（少しぼかした色を使い、斑点は粗さのむらに移す）
  const softened = texture(maps.color, uv()).level(float(2));
  const softLuminance = softened.r
    .mul(0.3)
    .add(softened.g.mul(0.59))
    .add(softened.b.mul(0.11));
  const scanHue = softened.rgb.div(softLuminance.max(0.001)).mul(0.144);
  const goldHue = mix(
    vec3(1.0, 0.74, 0.36),
    scanHue.mul(vec3(1.25, 1.2, 1.1)),
    0.45,
  );
  const occlusion = float(1).sub(ao);
  const goldColor = goldHue
    .mul(softLuminance.div(0.144).clamp(0.55, 1.2).mul(0.66))
    .mul(mix(float(0.8), float(1), relief))
    .mul(
      mix(
        vec3(1, 1, 1),
        vec3(0.55, 0.32, 0.16),
        occlusion.mul(0.9).clamp(0, 1),
      ),
    );

  // すり減った稜線から、赤茶の下地（ボーラス）がまばらにのぞく。非金属
  const wear = smoothstep(0.62, 0.82, mx_noise_float(vec3(uv().mul(90), 1.7)))
    .mul(relief)
    .mul(smoothstep(0.9, 0.99, ao))
    .mul(0.7);
  const bole = vec3(0.24, 0.07, 0.035);

  const speckle = luminance.sub(softLuminance);
  const colorNode = mix(mix(base.rgb, goldColor, gold), bole, wear.mul(gold))
    // 絵の際のクリーム色の地は、年月で少しくすませる（明るく平らだと厚紙に見える）
    .mul(float(1).sub(cream.mul(0.28)))
    // 溝の暗さは、直接光が支配的なこの部屋では色にも掛ける（ただし真っ黒に潰さない）
    .mul(mix(float(1), ao, 0.6));

  // 法線: 金箔の下地は磨いたジェッソでなめらかなので、平らな面ではスキャンの砂粒の凹凸を弱める
  // （ぼかした段の法線に寄せる）。飾りの部分は細かな凹凸を残す
  const blurredNormal = texture(maps.normal, uv()).level(float(3)).xyz;
  const normalEncoded = mix(
    fineNormal,
    mix(blurredNormal, fineNormal, relief),
    gold,
  );

  // 粗さ: 盛り上がった所（磨かれて摩耗した稜線）はなめらかに、溝はざらつかせる
  const scanRoughness = texture(maps.roughness, uv()).g;
  // 金箔の粗さ。参考画像の「艶の少ない金」は、平らな面がマット仕上げの金箔で、スポットの光を広く柔らかく返す。
  // - 平らな面: マットな金箔（0.46 前後）
  // - 飾りの斜面（法線マップの傾きが大きい所）: 磨かれた金（0.28 前後）。稜線に小さな光が乗る
  // - 溝（AO が暗い所）: ざらざら（+0.22）
  const goldRoughness = mix(float(0.48), float(0.34), relief)
    .add(
      float(1)
        .sub(smoothstep(0.75, 0.95, ao))
        .mul(0.22),
    )
    .add(speckle.abs().mul(0.6));
  const roughnessNode = mix(
    scanRoughness.mul(mix(float(1.25), float(0.9), ao)),
    goldRoughness,
    gold,
  );

  const metalnessNode = gold.mul(0.92).mul(float(1).sub(wear));

  return {
    colorNode,
    roughnessNode,
    metalnessNode,
    aoNode: ao,
    normalEncoded,
    goldMask: gold,
  };
}
